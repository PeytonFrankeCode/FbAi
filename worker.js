let serverInit = null;

// Lightweight, dependency-free text screen — reused for the public floor chat
// so broadcast messages get the same profanity/spam check as everything else.
import { moderateText, stripBidi } from './moderation.js';
import { noteRequest, newTally, mergeTallies, FLUSH_MS, isBlockedBot, TALLY_COUNTS } from './traffic-core.js';
import { keyForUrl as photoKeyForUrl } from './photo-archive-core.js';
import { isEarner } from './search-earners.js';
import { forGoogle } from './google-pages.js';
import { GameDay as GameDayRules, runOp as gameOp } from './game-core.js';

// This isolate's visitor tally (traffic-core.js), written to its own KV key
// every FLUSH_MS so the report can sum every isolate that served anyone.
const _isolateId = Math.random().toString(36).slice(2, 10);
const _visitors = newTally('');
// 0: an isolate writes on its first request. Most isolates live for a few
// requests and die; waiting FLUSH_MS before the first write lost nearly all
// of them (61 isolates reported 65 requests in ten minutes).
let _visitorsFlushedAt = 0;
const VISITORS_PREFIX = 'visitors:v1:';
const VISITORS_READ_MAX = 400;

function _countVisitor(request, url, env, ctx) {
  let kind = 'human';
  try {
    const cf = request.cf || {};
    const day = new Date().toISOString().slice(0, 10);
    kind = noteRequest(_visitors, {
      day, path: url.pathname, ua: request.headers.get('user-agent') || '',
      asn: cf.asn != null ? cf.asn : null, asOrg: cf.asOrganization || '', country: cf.country || '',
      verifiedBot: !!((cf.botManagement && cf.botManagement.verifiedBot) || cf.verifiedBotCategory),
    });
    if (env.KV && Date.now() - _visitorsFlushedAt > FLUSH_MS) {
      _visitorsFlushedAt = Date.now();
      // The headline counts ride in the key's metadata too, so the report
      // can total hundreds of isolates from the key list alone.
      const p = env.KV.put(`${VISITORS_PREFIX}${_visitors.day}:${_isolateId}`, JSON.stringify(_visitors),
        { expirationTtl: 9 * 86400, metadata: { c: TALLY_COUNTS.map(k => _visitors[k] || 0) } });
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p.catch(() => {}));
    }
  } catch (_) { /* counting must never break a request */ }
  return kind;
}

// Visitors who are not people get the page without the AdSense and Google
// Analytics scripts. An ad shown to a bot is an invalid impression, which is
// what costs an AdSense account; a bot that runs JavaScript also fakes a
// visit in Analytics. What a bot is: a declared one, one with no user agent,
// a browser-looking visitor from a cloud datacentre (traffic-core.js), or a
// Cloudflare-verified crawler. Verified crawlers used to keep the tags; live,
// Bing's page renderer (Microsoft's network, an ordinary Mac/Windows Chrome
// user agent, so Analytics' own bot filter misses it) loaded ~170 pages in
// two hours and ran the Analytics tag on every one. Search ranking does not
// read either script. Google's ad crawlers are the exception: AdSense looks
// for its own code on the page.
// Searches that cost money: live eBay calls and reads of the sales table. Kept the same as server.js's list
// (test/ebay-people-only.test.js). Express matches a path in any case and with
// a trailing slash, so the Worker compares it that way too.
export const EBAY_LIVE_PATHS = new Set(['/api/search', '/api/direct-search', '/api/variants', '/api/marketplace', '/api/price-estimate']);
export const NO_TAGS_FOR = new Set(['declaredBot', 'noUa', 'datacenter', 'blockedBot', 'verifiedBot']);
const AD_CRAWLER = /Mediapartners-Google|AdsBot-Google|Google-Adwords|Google-Display-Ads/i;
export const stripsTags = (kind, ua) => NO_TAGS_FOR.has(kind) && !AD_CRAWLER.test(String(ua || ''));
export class BotTagRemover {
  constructor() { this.removed = 0; }
  element(el) {
    // The analytics loader is inline (data-ga): it injects gtag.js itself.
    const isGaLoader = el.getAttribute('data-ga') != null;
    const src = el.getAttribute('src') || el.getAttribute('data-ad-src') || '';
    if (!isGaLoader && !/adsbygoogle\.js|googletagmanager\.com/.test(src)) return;
    el.remove();
    this.removed++;
  }
}

// GET /api/debug/visitors[?day=YYYY-MM-DD] — every isolate's tally for the day,
// summed: people vs datacentres vs declared bots, and by network and country.
// Admin only. Up to FLUSH_MS behind.
async function visitorsReport(request, url, env) {
  const key = request.headers.get('x-admin-key') || url.searchParams.get('key') || '';
  if (!env.ADMIN_PASSWORD || key !== env.ADMIN_PASSWORD) {
    return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } });
  }
  // ?days=N (Dec 2026, the Admin page's Visitors table): each day's totals
  // from the key list's metadata alone, newest first.
  const nDays = Math.min(31, Math.max(0, Number(url.searchParams.get('days')) || 0));
  if (nDays) {
    const days = [];
    for (let i = 0; i < nDays; i++) {
      const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      const sum = TALLY_COUNTS.map(() => 0);
      let isolates = 0, hasHp = false, cur;
      do {
        const page = await env.KV.list({ prefix: `${VISITORS_PREFIX}${d}:`, cursor: cur });
        for (const k of page.keys) {
          const c = k.metadata && Array.isArray(k.metadata.c) ? k.metadata.c : null;
          if (!c) continue;
          isolates++;
          if (c.length > TALLY_COUNTS.indexOf('humanPages')) hasHp = true;
          TALLY_COUNTS.forEach((_, j) => { sum[j] += Number(c[j]) || 0; });
        }
        cur = page.list_complete ? null : page.cursor;
      } while (cur);
      const c = Object.fromEntries(TALLY_COUNTS.map((k, j) => [k, sum[j]]));
      // humanPages is counted from Dec 21, 2026: null on days before, not zero.
      days.push({ day: d, isolates, ...c, humanPages: hasHp ? c.humanPages : null });
    }
    return new Response(JSON.stringify({ available: true, generatedAt: new Date().toISOString(), days }),
      { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
  const day = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get('day') || '') ? url.searchParams.get('day') : new Date().toISOString().slice(0, 10);
  // A busy day is 500+ isolates. Reading every key one after another took
  // a minute and ran into the Worker's per-request limits, so: totals come
  // from the key list's metadata (one call per 1,000 keys), and the
  // breakdowns (network, country, agent, path) from the busiest isolates'
  // full tallies, read 50 at a time.
  const keys = [];
  let cursor;
  do {
    const page = await env.KV.list({ prefix: `${VISITORS_PREFIX}${day}:`, cursor });
    keys.push(...page.keys);
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  const counted = (k) => k.metadata && Array.isArray(k.metadata.c) ? k.metadata.c : null;
  const fromMeta = keys.filter(counted);
  const pick = keys.slice().sort((a, b) => ((counted(b) || [1e9])[0]) - ((counted(a) || [1e9])[0])).slice(0, VISITORS_READ_MAX);
  const tallies = [];
  for (let i = 0; i < pick.length; i += 50) {
    const got = await Promise.all(pick.slice(i, i + 50).map(k => env.KV.get(k.name, 'json').catch(() => null)));
    tallies.push(...got.filter(Boolean));
  }
  const merged = mergeTallies(tallies);
  // Every key carried its counts: the totals are exact over all of them,
  // whichever isolates the breakdowns were read from.
  if (fromMeta.length === keys.length && keys.length) {
    const sum = TALLY_COUNTS.map((_, i) => fromMeta.reduce((t, k) => t + (Number(counted(k)[i]) || 0), 0));
    const c = Object.fromEntries(TALLY_COUNTS.map((k, i) => [k, sum[i]]));
    Object.assign(merged, {
      isolates: keys.length, requests: c.total, pages: c.pages, api: c.api, assets: c.assets, humanPages: c.humanPages,
      visitors: { human: c.human, datacenter: c.datacenter, declaredBot: c.declaredBot, noUa: c.noUa, verifiedBot: c.verifiedBot, blockedBot: c.blockedBot },
      botShare: c.total ? Math.round((1 - c.human / c.total) * 1000) / 10 : null,
    });
  }
  const body = { available: true, generatedAt: new Date().toISOString(),
    note: 'Counted at the front of the Worker for every request, pages included, summed over every isolate. Up to a minute behind per isolate.',
    breakdownsFrom: `${tallies.length} of ${keys.length} isolates (the busiest)`,
    ...merged };
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

// Last-line-of-defense traps. If anything inside the Worker rejects or
// throws asynchronously without being caught, Cloudflare otherwise serves
// its own HTML "Worker threw exception" error page — which the frontend
// can't parse and shows as "Server returned non-JSON (HTTP 500): <!DOCTYPE
// html>...". Both 'error' (sync throw in a microtask / setTimeout) and
// 'unhandledrejection' (rejected promise) need preventDefault() to keep
// Cloudflare from hijacking the response.
try {
  if (typeof addEventListener === 'function') {
    addEventListener('unhandledrejection', (event) => {
      console.error('[worker] unhandledrejection:', event.reason && event.reason.stack || event.reason);
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
    });
    addEventListener('error', (event) => {
      const err = event && (event.error || event.message);
      console.error('[worker] error event:', err && err.stack || err);
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
    });
  }
} catch (_) { /* preflight environment without addEventListener */ }

async function init(env) {
  if (serverInit) return serverInit;

  for (const [key, val] of Object.entries(env)) {
    if (typeof val === 'string') process.env[key] = val;
  }
  process.env.CF_WORKER = '1';

  // server.js is CommonJS. When dynamically imported, esbuild/wrangler may
  // wrap module.exports under `.default`, so reach through both shapes.
  const mod = await import('./server.js');
  const exports = (mod && mod.default) ? mod.default : mod;
  const { app, connectDB, getSessionUserByToken, checkAlerts, processScanLeadDrip, backfillPlayerAliases, archiveListingPhotos, buildPriceBlocks, warmSoldStats, warmMarket, checkCollectionHealth, sendMarketDigest, trialReminders, warmParallelLadder, parallelLadderMissing, runEstimatorBacktest, priceBlocksMissing, flushD1Usage, flushTraffic, cacheGet, renderPriceBlock, pricedHead, bizRevalueAll, collectionWeekly, bountyTick, auctionPilotTick, priceCardCore, newsForPlayerHtml, buildPlayerSpotlights, playerSpotlightsDue, renderSpotlight } = exports;
  if (typeof connectDB !== 'function' || !app) {
    throw new Error('server.js did not export { app, connectDB } — got keys: ' + Object.keys(exports || {}).join(','));
  }
  // Pass the Cloudflare env in so connectDB can grab the KV binding for
  // persistent storage. KV is request-scoped, so this only works on the
  // first request — preload happens once, subsequent saves use the cached
  // binding stored inside db.js.
  await connectDB(env);
  // Anything the scheduled handler needs must be listed here as well as
  // exported from server.js. This is a whitelist, and forgetting a name here
  // does not fail — the cron just never calls it.
  serverInit = { app, getSessionUserByToken, checkAlerts, processScanLeadDrip, backfillPlayerAliases, archiveListingPhotos, buildPriceBlocks, warmSoldStats, warmMarket, checkCollectionHealth, sendMarketDigest, trialReminders, warmParallelLadder, parallelLadderMissing, runEstimatorBacktest, priceBlocksMissing, flushD1Usage, flushTraffic, cacheGet, renderPriceBlock, pricedHead, bizRevalueAll, collectionWeekly, bountyTick, auctionPilotTick, priceCardCore, newsForPlayerHtml, buildPlayerSpotlights, playerSpotlightsDue, renderSpotlight };
  return serverInit;
}

// Minimal stream-free Express adapter — no @whatwg-node/server needed.
// All API responses use res.json()/res.send()/res.end() which all funnel
// through write() + end(), so this covers the full API surface.
function expressToFetch(app, request, bodyBuffer) {
  const url = new URL(request.url);
  const reqHeaders = {};
  request.headers.forEach((v, k) => { reqHeaders[k] = v; });

  return new Promise((resolve) => {
    // Forward declarations so the req.on shim can call into `fallback`
    // when body-parser's setTimeout-queued end callback throws.
    let fallbackRef = null;
    const req = {
      method: request.method,
      url: url.pathname + url.search,
      path: url.pathname,
      headers: reqHeaders,
      body: undefined,
      // raw-body (used by express.json) bails with "stream is not readable"
      // when `stream.readable` is defined and falsy. Without these flags our
      // shim inherits a falsy `readable` from the IncomingMessage prototype
      // that nodejs_compat layers on, so every POST body throws before
      // raw-body even tries to read it. Spelling out the stream-state flags
      // here keeps the shim looking like a fresh, readable request.
      readable: true,
      complete: false,
      readableEnded: false,
      destroyed: false,
      aborted: false,
      socket: { remoteAddress: reqHeaders['cf-connecting-ip'] || '127.0.0.1', encrypted: true },
      // Express's req.protocol getter reads connection.encrypted, not socket.
      // Marking it true here ensures Stripe success_url etc. resolve to https.
      connection: { remoteAddress: reqHeaders['cf-connecting-ip'] || '127.0.0.1', encrypted: true },
      httpVersion: '1.1',
      on(event, handler) {
        if (event === 'data' && bodyBuffer) {
          try { handler(bodyBuffer); }
          catch (e) { if (fallbackRef) fallbackRef(e, 'req.on data'); else throw e; }
        }
        if (event === 'end') {
          setTimeout(() => {
            // body-parser's end handler parses the body and calls next().
            // If JSON.parse / iconv decode / etc. throws synchronously
            // here, the error is outside any Express Layer call, so the
            // async-rejection patch in server.js can't catch it. Route
            // it through our fallback so we still respond with JSON.
            try { handler(); }
            catch (e) { if (fallbackRef) fallbackRef(e, 'req.on end'); else throw e; }
          }, 0);
        }
        return this;
      },
      resume() { return this; },
      pause() { return this; },
      pipe() { return this; },
      unpipe() { return this; },
      read() { return bodyBuffer || null; },
      // EventEmitter-shape methods. raw-body (used by express.json) calls
      // `stream.removeListener(...)` five times during cleanup. Without
      // these, that synchronously throws TypeError on every POST with a
      // body, and Cloudflare serves its own HTML 1101 page before any
      // user-land catch can fire. The shim discards all events anyway
      // since the only ones we synthesize are 'data' and 'end' above —
      // these methods just need to exist and not throw.
      removeListener() { return this; },
      removeAllListeners() { return this; },
      off() { return this; },
      once(event, handler) { return this.on(event, handler); },
      emit() { return true; },
      addListener(event, handler) { return this.on(event, handler); },
      listeners() { return []; },
      listenerCount() { return 0; },
      setMaxListeners() { return this; },
      eventNames() { return []; },
    };

    const resChunks = [];
    let statusCode = 200;
    const resHeaders = {};
    let finished = false;
    // A route answering text/event-stream (Huddle AI's streamed answers) is
    // sent as it is written: the Response goes out on the first write and
    // later writes flow through, instead of being held until end().
    let streamWriter = null;
    const startStream = (self) => {
      const ts = new TransformStream();
      streamWriter = ts.writable.getWriter();
      const objStatus = (self && Number.isInteger(self.statusCode)) ? self.statusCode : statusCode;
      resolve(new Response(ts.readable, { status: objStatus, headers: resHeaders }));
    };
    const isEventStream = () => /^text\/event-stream/i.test(resHeaders['content-type'] || '');

    const res = {
      statusCode: 200,
      finished: false,
      locals: {},
      setHeader(name, value) {
        resHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
        return this;
      },
      getHeader(name) { return resHeaders[name.toLowerCase()]; },
      getHeaders() { return { ...resHeaders }; },
      hasHeader(name) { return name.toLowerCase() in resHeaders; },
      removeHeader(name) { delete resHeaders[name.toLowerCase()]; },
      writeHead(code, reasonOrHeaders, maybeHeaders) {
        statusCode = code;
        this.statusCode = code;
        const hdrs = (typeof reasonOrHeaders === 'object' && reasonOrHeaders) ? reasonOrHeaders : (maybeHeaders || {});
        Object.entries(hdrs).forEach(([k, v]) => { resHeaders[k.toLowerCase()] = String(v); });
        return this;
      },
      write(chunk, encoding) {
        if (typeof chunk === 'string') chunk = Buffer.from(chunk, encoding || 'utf8');
        if (!streamWriter && !finished && isEventStream()) startStream(this);
        if (streamWriter) { streamWriter.write(new Uint8Array(chunk)).catch(() => {}); return true; }
        resChunks.push(chunk);
        return true;
      },
      flushHeaders() { if (!streamWriter && !finished && isEventStream()) startStream(this); },
      end(chunk, encoding) {
        if (finished) return;
        finished = true;
        this.finished = true;
        if (streamWriter) {
          if (chunk) streamWriter.write(new Uint8Array(typeof chunk === 'string' ? Buffer.from(chunk, encoding || 'utf8') : chunk)).catch(() => {});
          streamWriter.close().catch(() => {});
          return;
        }
        if (chunk) {
          if (typeof chunk === 'string') chunk = Buffer.from(chunk, encoding || 'utf8');
          resChunks.push(chunk);
        }
        const body = resChunks.length ? Buffer.concat(resChunks) : null;
        // Read the status off the response object, not just the closure.
        //
        // Express's res.status(404) assigns this.statusCode directly; only
        // writeHead() ever touched the closure variable, and res.send()/json()
        // do not call writeHead. So every error in the Worker was answered
        // HTTP 200 with the error merely described in the body: 401s that
        // clients checking `r.ok` read as success, and 404 pages that a
        // crawler indexes as real content. Verified against three live
        // endpoints before fixing.
        const objStatus = (this && Number.isInteger(this.statusCode)) ? this.statusCode : null;
        const finalStatus = (objStatus && objStatus !== 200) ? objStatus : statusCode;
        resolve(new Response(body, { status: finalStatus, headers: resHeaders }));
      },
      on() { return this; },
      once() { return this; },
      emit() { return this; },
      off() { return this; },
      addListener() { return this; },
      removeListener() { return this; },
    };

    const fallback = (err, where) => {
      if (finished) return;
      finished = true;
      if (streamWriter) {
        if (err) console.error(`Express ${where} error mid-stream:`, err && err.stack || err);
        streamWriter.write(new TextEncoder().encode(`event: error\ndata: ${JSON.stringify({ error: 'Server error' })}\n\n`)).catch(() => {});
        streamWriter.close().catch(() => {});
        return;
      }
      this && true; // no-op to keep finished closure happy under bundlers
      if (err) {
        console.error(`Express ${where} error:`, err && err.stack || err);
        resolve(new Response(
          JSON.stringify({ error: 'Server error', where, detail: String(err && err.message || err) }),
          { status: 500, headers: { 'content-type': 'application/json' } }
        ));
      } else {
        resolve(new Response(
          JSON.stringify({ error: 'Not Found' }),
          { status: 404, headers: { 'content-type': 'application/json' } }
        ));
      }
    };
    // Now that fallback is defined, hand its reference to req.on so the
    // setTimeout-queued end callback can route errors back here.
    fallbackRef = fallback;

    // Both sync throws and async rejections from app() need to land back here
    // as a JSON response — otherwise the Worker emits an unhandled rejection
    // and Cloudflare serves its own HTML 500 page, which the frontend can't
    // parse and shows as "Server returned non-JSON".
    try {
      const ret = app(req, res, (err) => fallback(err, 'next'));
      if (ret && typeof ret.then === 'function') {
        ret.catch(e => fallback(e, 'async'));
      }
    } catch (e) {
      fallback(e, 'sync');
    }
  });
}

// ---------------------------------------------------------------------------
// FloorRoom — Durable Object for live presence on The Floor.
//
// One global instance (idFromName('global')) holds every connected client's
// WebSocket plus their last-known avatar position and profile, and relays
// position updates to everyone else. State is in-memory only: a relay needs
// no persistence (if the room hibernates, nobody's connected anyway).
//
// Wire protocol (JSON both ways):
//   client → server: { t:'join', name, emoji, color, username, x, y }
//                     { t:'move', x, y }
//   server → client: { t:'welcome', id, players:[{id,name,emoji,color,x,y}] }
//                     { t:'join',  player:{id,...} }
//                     { t:'move',  id, x, y }
//                     { t:'leave', id }
//
// Note: position broadcast is O(n²) per tick (fine for a modest floor). When
// the floor gets busy this is where to add interest management / rate caps.
// ---------------------------------------------------------------------------
export class FloorRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = new Map(); // id -> { ws, id, profile, x, y, voice }
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.accept(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  accept(ws) {
    ws.accept();
    const id = crypto.randomUUID();
    const session = { ws, id, profile: null, x: 480, y: 300, voice: false, muted: false };
    this.sessions.set(id, session);

    ws.addEventListener('message', (evt) => {
      let msg;
      try { msg = JSON.parse(typeof evt.data === 'string' ? evt.data : ''); }
      catch (_) { return; }
      if (!msg || typeof msg !== 'object') return;

      if (msg.t === 'join') {
        const ap = msg.appearance && typeof msg.appearance === 'object' ? msg.appearance : null;
        session.profile = {
          name: String(msg.name || 'Collector').slice(0, 24),
          emoji: String(msg.emoji || '🙂').slice(0, 8),
          color: String(msg.color || '#5ece99').slice(0, 16),
          username: String(msg.username || '').slice(0, 32),
          appearance: ap ? {
            skin: String(ap.skin || '').slice(0, 16),
            shirt: String(ap.shirt || '').slice(0, 16),
            pants: String(ap.pants || '').slice(0, 16),
            hair: String(ap.hair || '').slice(0, 16),
            hairStyle: String(ap.hairStyle || '').slice(0, 16),
            hat: String(ap.hat || '').slice(0, 16),
            accessory: String(ap.accessory || '').slice(0, 16),
          } : null,
        };
        if (typeof msg.x === 'number') session.x = msg.x;
        if (typeof msg.y === 'number') session.y = msg.y;
        const players = [];
        for (const s of this.sessions.values()) {
          if (s.id !== id && s.profile) players.push({ id: s.id, ...s.profile, x: s.x, y: s.y });
        }
        this.sendTo(ws, { t: 'welcome', id, players });
        this.broadcast({ t: 'join', player: { id, ...session.profile, x: session.x, y: session.y } }, id);
      } else if (msg.t === 'move') {
        if (typeof msg.x === 'number') session.x = msg.x;
        if (typeof msg.y === 'number') session.y = msg.y;
        if (session.profile) this.broadcast({ t: 'move', id, x: session.x, y: session.y }, id);
      } else if (msg.t === 'chat') {
        // Public floor chat — a message to everyone currently on the floor.
        if (!session.profile) return;
        const text = stripBidi(msg.text).replace(/\s+/g, ' ').trim().slice(0, 300);
        if (!text) return;
        let check; try { check = moderateText(text); } catch (_) { check = { allowed: true }; }
        if (check && check.allowed === false) {
          this.sendTo(session.ws, { t: 'chatblocked', reason: check.reason || 'blocked' });
          return;
        }
        // include the sender (no exceptId) so their own line shows up too
        this.broadcast({ t: 'chat', id, name: session.profile.name, emoji: session.profile.emoji, text, at: Date.now() });
      } else if (msg.t === 'voice-join') {
        // The collector turned on their mic. This DO is only the signaling
        // relay — the audio itself flows peer-to-peer over WebRTC. Tell the
        // newcomer who is already talking so THEY open the offers (deterministic
        // caller = newcomer avoids both sides offering at once / glare).
        if (!session.profile) return;
        session.voice = true;
        session.muted = false;                 // mic just turned on — start unmuted
        const peers = [];
        for (const s of this.sessions.values()) {
          if (s.id !== id && s.voice && s.profile) peers.push({ id: s.id, muted: !!s.muted });
        }
        this.sendTo(session.ws, { t: 'voice-peers', peers });
        this.broadcast({ t: 'voice-join', id }, id);
      } else if (msg.t === 'voice-leave') {
        session.voice = false;
        session.muted = false;
        this.broadcast({ t: 'voice-leave', id }, id);
      } else if (msg.t === 'voice-mute') {
        // Broadcast this collector's mute state so everyone on voice sees the
        // muted badge (a muted mic just sends silence — indistinguishable from
        // "not talking" — so it has to be signaled explicitly).
        if (!session.voice) return;
        session.muted = !!msg.muted;
        this.broadcast({ t: 'voice-mute', id, muted: session.muted }, id);
      } else if (msg.t === 'voice-signal') {
        // Relay an opaque WebRTC blob (SDP offer/answer or ICE candidate) to one
        // specific peer. The server never inspects it — pure pass-through.
        const target = this.sessions.get(msg.to);
        if (target && target.ws) this.sendTo(target.ws, { t: 'voice-signal', from: id, data: msg.data });
      }
    });

    const drop = () => {
      if (this.sessions.delete(id)) {
        if (session.voice) this.broadcast({ t: 'voice-leave', id }, id);
        this.broadcast({ t: 'leave', id }, id);
      }
    };
    ws.addEventListener('close', drop);
    ws.addEventListener('error', drop);
  }

  sendTo(ws, obj) { try { ws.send(JSON.stringify(obj)); } catch (_) { /* closing */ } }

  broadcast(obj, exceptId) {
    const str = JSON.stringify(obj);
    for (const s of this.sessions.values()) {
      if (s.id === exceptId) continue;
      try { s.ws.send(str); } catch (_) { /* closing */ }
    }
  }
}

// ---------------------------------------------------------------------------
// UserInbox — per-user Durable Object for real-time direct messages.
//
// One instance per username (idFromName(username)) holds that user's open
// sockets across their devices/tabs. The worker authenticates the WS upgrade
// (token → username) before routing here, so a socket only ever lands in its
// own owner's inbox. After Express persists a DM, the worker POSTs /notify to
// the recipient's and sender's inboxes, which fan it out to live sockets:
//   server → client: { t:'dm', message:{id,from,text,card,at}, with:<other user> }
// ---------------------------------------------------------------------------
export class UserInbox {
  constructor(state, env) { this.state = state; this.env = env; this.sockets = new Set(); }

  async fetch(request) {
    // Internal delivery hop from the worker (not a WebSocket): fan a message out.
    if (request.headers.get('Upgrade') !== 'websocket') {
      if (request.method === 'POST') {
        let payload; try { payload = await request.json(); } catch (_) { payload = null; }
        if (payload && payload.message) this.broadcast({ t: 'dm', message: payload.message, with: payload.with || null });
        return new Response('ok');
      }
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    server.accept();
    this.sockets.add(server);
    const drop = () => this.sockets.delete(server);
    server.addEventListener('close', drop);
    server.addEventListener('error', drop);
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(obj) {
    const str = JSON.stringify(obj);
    for (const ws of this.sockets) { try { ws.send(str); } catch (_) { this.sockets.delete(ws); } }
  }
}

// ---------------------------------------------------------------------------
// GameDay — Durable Object for One of One, the daily game (server.js "One of
// One"; rules in game-core.js). One instance per date (idFromName('2026-11-12')).
//
// It holds the three things that have to be exactly right and in one place:
// the day's prompts as first dealt, how many players gave each answer, and
// every player's round with the moment each prompt's clock started. A count is
// read, changed and written back, and here that happens to one request at a
// time, which KV (last writer wins) and D1 (a write per answer against its
// daily allowance) could not promise.
//
// server.js posts { op, ... } and gets JSON back; the rules run unchanged
// against this object's storage. A month after a day's pack is set the object
// clears itself: by then the admin page has copied the day's numbers to KV.
// ---------------------------------------------------------------------------
const GAME_KEEP_MS = 30 * 86400000;
export class GameDay {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.day = new GameDayRules({ get: (k) => state.storage.get(k), put: (k, v) => state.storage.put(k, v) });
  }

  async fetch(request) {
    let m = null;
    try { m = await request.json(); } catch (_) { m = null; }
    if (!m || typeof m.op !== 'string') return Response.json({ error: 'op' }, { status: 400 });
    const out = await gameOp(this.day, m, Date.now());
    if (m.op === 'pack' && out && out.set) {
      try { await this.state.storage.setAlarm(Date.now() + GAME_KEEP_MS); } catch (_) { /* cleanup is a nicety */ }
    }
    return Response.json(out === undefined ? null : out);
  }

  async alarm() { await this.state.storage.deleteAll(); }
}

// The price-block map, loaded once per isolate.
//
// Written daily by buildPriceBlocks() on the cron. Held in module scope for
// the same reason as the redirects: this is consulted on the most-visited
// pages on the site, and a KV read per request would be both slower and
// billable for no benefit — the value changes once a day.
//
// Deliberately no D1 on this path at all. The alternative design queried the
// database per page view behind a cache; this one costs a visitor nothing.
let _priceBlocks = null;
let _priceBlocksAt = 0;
const PRICE_BLOCKS_ISOLATE_TTL = 3600000;   // an hour, so a long-lived isolate still refreshes

async function priceBlocks(env) {
  const now = Date.now();
  if (_priceBlocks && (now - _priceBlocksAt) < PRICE_BLOCKS_ISOLATE_TTL) return _priceBlocks;
  let loaded = null;
  try {
    const { cacheGet } = await init(env);
    if (cacheGet) loaded = await cacheGet('priceblocks:v1');
  } catch (err) {
    console.error('price blocks unavailable:', err && err.message);
  }
  // An empty map on failure, cached like any other result. The page then
  // renders exactly as it does today — the slot stays empty — rather than the
  // request paying for a retry on every hit.
  _priceBlocks = loaded && loaded.pages ? loaded : { pages: {}, from: '', to: '' };
  _priceBlocksAt = now;
  return _priceBlocks;
}

// The price beside each card in a checklist (Dec 2026). The build stores each
// priced page's cards in one of CARD_SHARDS KV values; an isolate keeps the
// shards it has read for an hour, like the main map.
const _cardShards = new Map();
async function cardPriceList(env, core, pageKey) {
  if (!core || !pageKey) return null;
  const i = core.cardShard(pageKey);
  const now = Date.now();
  let hit = _cardShards.get(i);
  // A shard that was not there yet (the build had not run) is asked again
  // after five minutes, not held empty for the hour.
  if (!hit || now - hit.at >= (hit.empty ? 300000 : PRICE_BLOCKS_ISOLATE_TTL)) {
    let pages = {};
    try {
      const { cacheGet } = await init(env);
      const v = cacheGet ? await cacheGet(core.CARD_KEY_PREFIX + i) : null;
      if (v && v.pages) pages = v.pages;
    } catch (err) { console.error('card prices unavailable:', err && err.message); }
    _cardShards.set(i, hit = { at: now, pages, empty: !Object.keys(pages).length });
  }
  return hit.pages[pageKey] || null;
}

// "The last 30 days" on a player's page (player-spotlight.js), one KV value
// kept for an hour like the price map.
let _spots = null, _spotsAt = 0;
async function playerSpots(env) {
  const now = Date.now();
  if (_spots && now - _spotsAt < (_spots.empty ? 300000 : PRICE_BLOCKS_ISOLATE_TTL)) return _spots.pages;
  let v = null;
  try { const { cacheGet } = await init(env); v = cacheGet ? await cacheGet('playerspot:v1') : null; }
  catch (err) { console.error('player spotlights unavailable:', err && err.message); }
  _spots = { pages: (v && v.pages) || {}, empty: !(v && v.pages) }; _spotsAt = now;
  return _spots.pages;
}

// A subset page lists cards of its product, so it reads the product's list.
export function cardListKeyForPath(pathname) {
  const key = priceKeyForPath(pathname);
  if (!key) return null;
  const m = /^subset:([^/]+)\//.exec(key);
  return m ? `set:${m[1]}` : key;
}

// <li data-ck="..."> sets the card; the <a> inside it gets the price at its
// end, so it sits on the card's own line.
class CardPriceFiller {
  constructor(list, core) { this.list = list; this.core = core; this.cur = null; this.filled = 0; }
  element(el) {
    if (el.tagName === 'li') { this.cur = el.getAttribute('data-ck'); return; }
    const ck = this.cur;
    this.cur = null;
    const html = ck ? this.core.cardPriceHtml(this.list[ck]) : '';
    if (html) { el.append(html, { html: true }); this.filled++; }
  }
}

// Fill the empty <div class="lp-price-slot"> the build left behind.
//
// HTMLRewriter rather than a string replace on the body: it streams, so the
// response starts flowing before the whole document is in memory, and it
// cannot accidentally match the same class name inside a script or an
// attribute somewhere else on the page.
class PriceSlotFiller {
  // The renderer is passed in rather than imported at module scope: it lives
  // in server.js's dependency graph, which is loaded lazily by init(), and
  // reaching for it as a global would be undefined on the first request.
  constructor(blocks, render) { this.blocks = blocks; this.render = render; this.filled = 0; }
  element(el) {
    const key = el.getAttribute('data-price-key');
    if (!key) return;
    const summary = this.blocks.pages[key];
    if (!summary) return;               // too little data — leave the slot empty
    const html = this.render(summary, {
      // A page priced from the longer window carries its own dates.
      noun: summary.noun, from: summary.from || this.blocks.from, to: summary.to || this.blocks.to,
      kind: key.split(':')[0],
    });
    if (html) { el.setInnerContent(html, { html: true }); this.filled++; }
  }
}

// A rookie class page's table (/rookies/2024/), from the same map.
class RookieClassFiller {
  constructor(blocks, core) { this.blocks = blocks; this.core = core; }
  element(el) {
    const html = this.core.renderRookieClass(this.blocks, (el.getAttribute('data-members') || '').split(' '), el.getAttribute('data-rookie-class'));
    if (html) el.setInnerContent(html, { html: true });
  }
}

// The price key a URL corresponds to, derived from the path rather than read
// off the page.
//
// It has to come from the URL because of streaming order. HTMLRewriter emits
// the <head> before it reaches the body, and the ad tag is in the head while
// data-price-key is in the body — so by the time the slot tells us whether
// this page has prices, the script has already gone out. The build writes the
// key from the same id the path is built from, so the path is an equally good
// source and one we have up front.
//
//   /sets/2024-panini-prizm-football/        -> set:2024-panini-prizm-football
//   /sets/2024-panini-prizm-football/downtown/ -> subset:2024-panini-prizm-football/downtown
//   /players/caleb-williams/                 -> player:caleb-williams
// Which paths are allowed to answer with HTML.
//
// not_found_handling is "single-page-application", so the ASSETS binding
// returns index.html — status 200, ad tag and all — for EVERY path it does
// not recognise. Measured: /wp-admin/, /.env and /this-page-does-not-exist
// each came back 200 with the AdSense script on them. That is three problems
// at once: ads on a page with no content, a soft 404 for Google to index,
// and — the one that matters — ad impressions painted against the bot scans
// this worker's own comments note arriving at /wp-admin/*. Invalid traffic
// costs an AdSense account rather than an application.
//
// The fallback is covering very little. The app uses path routing for exactly
// two views; everything else (Checklists, Market, Community) lives at / and
// switches without touching the URL:
//
//   const PATH_VIEWS = { inventory: '/inventory', stats: '/stats' };
//
// So the allowlist is short, and anything outside it that still came back as
// HTML is the fallback rather than a real page.
//
// DELIBERATELY BY PATH ONLY. An unknown slug UNDER these prefixes — a typo'd
// /players/xyz/ — still answers 200, because telling a real landing page from
// the fallback needs the body, and 4,654 set pages make an exact index
// expensive. That case is already handled: the ad gate gives it a price key
// that misses and strips the tag. What this closes is the scan traffic, which
// is the part that generates impressions.
const SPA_HTML_ROUTES = new Set(['/', '/inventory', '/stats', '/play']);
const HTML_PREFIXES = [/^\/sets\//, /^\/players\//, /^\/teams\//, /^\/rookies(\/|$)/, /^\/news(\/|$)/,
  // The same pages for the other sports (build-landing-pages.js).
  /^\/(basketball|baseball)\/(sets|players|teams)\//];

// The static pages in public/, WITHOUT their extension.
//
// Cloudflare's assets serve pretty URLs (html_handling defaults to
// auto-trailing-slash): a request for /admin.html is answered with a 307 to
// /admin, and /admin serves admin.html. Allowing only the ".html" spelling
// meant every one of these pages 404'd at the address it is actually served
// from — the admin page, and the about, privacy, terms and contact pages the
// footer links to. soft-404.test.js checks this list against public/ on disk,
// so a page added without being listed fails the suite instead of vanishing.
export const STATIC_PAGES = new Set([
  '_avatar-preview', 'about', 'admin', 'ai', 'admin-news', 'business', 'contact', 'diag', 'index',
  'insert-desk', 'methodology', 'overlay', 'parallel-desk', 'privacy', 'sale-desk',
  'sort-desk', 'terms', 'usage', 'affiliate', 'partner-terms', 'es',
]);

export function isKnownHtmlPath(pathname) {
  const p = String(pathname || '/').replace(/\/+$/, '') || '/';
  if (SPA_HTML_ROUTES.has(p)) return true;
  // about.html, contact.html, privacy.html, terms.html, methodology.html…
  if (/\.html$/i.test(p)) return true;
  // ...and the same pages as Cloudflare actually serves them: /admin, /about.
  if (STATIC_PAGES.has(p.slice(1))) return true;
  return HTML_PREFIXES.some(re => re.test(pathname));
}

// One of One's pack files (scripts/build-daily-game.js), which the Worker
// refuses to serve.
export function isGamePackPath(pathname) {
  return /^\/data\/game(\/|$)/i.test(String(pathname || ''));
}

// A real 404, carrying no ad tag.
//
// Deliberately not the app shell with a 404 status: the shell is what puts the
// ad script on the page in the first place, and a junk URL should cost nothing
// to serve. Small, styled enough not to look broken, and it links home.
export function notFoundResponse() {
  const body = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, follow" />
<title>Page not found — The Card Huddle</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
       background:#0d1117;color:#c9d1d9;font:16px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
       text-align:center;padding:24px}
  h1{font-size:1.4rem;margin:0 0 .5rem;color:#e6edf3}
  p{margin:0 0 1.25rem;color:#8b949e}
  a{display:inline-block;padding:.6rem 1.1rem;border-radius:999px;background:#5ece99;
    color:#0d1117;font-weight:700;text-decoration:none}
</style></head>
<body><main>
  <h1>That page doesn't exist</h1>
  <p>The link may be out of date, or the address mistyped.</p>
  <a href="/">Search card prices &rarr;</a>
</main></body></html>`;
  return new Response(body, {
    status: 404,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'X-Robots-Tag': 'noindex',
    },
  });
}

// GET /api/photo?u=<eBay image url> -> the archived copy, or a 404.
export function isEbayImageUrl(u) {
  try {
    const x = new URL(String(u || ''));
    return x.protocol === 'https:' && /(^|\.)ebayimg\.com$/i.test(x.hostname);
  } catch (_) { return false; }
}

const PHOTO_ARCHIVE_RETIRED = true;
async function servePhoto(request, env, ctx, url) {
  // Retired (owner, Oct 2026): the site no longer keeps copies of sellers'
  // listing photos (server.js archiveListingPhotos). Gone, and cached as gone.
  if (PHOTO_ARCHIVE_RETIRED) {
    return new Response('Photo archive retired', { status: 410, headers: { 'Cache-Control': 'public, max-age=86400' } });
  }
  const src = url.searchParams.get('u') || '';
  if (!isEbayImageUrl(src)) return new Response('Not an eBay image', { status: 400 });
  if (!env.PHOTOS) return new Response('No photo archive', { status: 404 });
  const cache = (typeof caches !== 'undefined' && caches.default) || null;
  const cacheKey = new Request(url.toString(), { method: 'GET' });
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }
  const key = await photoKeyForUrl(src, crypto.subtle);
  const obj = await env.PHOTOS.get(key);
  if (!obj) {
    // Not archived (yet, or eBay had already purged it): a short-lived miss, so
    // a copy the cron stores later is picked up.
    return new Response('Not archived', { status: 404, headers: { 'Cache-Control': 'public, max-age=3600' } });
  }
  const headers = new Headers({
    'Content-Type': (obj.httpMetadata && obj.httpMetadata.contentType) || 'image/jpeg',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Photo-Source': 'archive',
  });
  const resp = new Response(request.method === 'HEAD' ? null : obj.body, { status: 200, headers });
  if (cache && request.method === 'GET') ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}

export function priceKeyForPath(pathname) {
  const p = pathname.replace(/\/+$/, '');
  let m = p.match(/^\/players\/([^/]+)$/);
  if (m) return `player:${m[1]}`;
  m = p.match(/^\/sets\/([^/]+)\/([^/]+)$/);
  if (m) return `subset:${m[1]}/${m[2]}`;
  m = p.match(/^\/sets\/([^/]+)$/);
  // A year hub (/sets/2024/) is not a product and has no price block; it is
  // simply a key that will miss, which is the correct outcome for it.
  if (m) return `set:${m[1]}`;
  return null;
}

// Which generated pages need a price block to be worth indexing, and the key
// it would be under. Product, set and player pages are a reformatted checklist
// without one: the same card lists Checklist Insider and Cardboard Connection
// publish, which is what AdSense rejected the site for, three times, as low
// value content. Hubs, year hubs and team pages are navigation and stay.
// Basketball and baseball keys carry their sport; the price blocks are built
// from football's sales only, so for now those pages are never priced.
export function pricedPageKey(pathname) {
  const m = pathname.replace(/\/+$/, '').match(/^\/(?:(basketball|baseball)\/)?(sets|players)\/([^/]+)(?:\/([^/]+))?$/);
  if (!m) return null;
  const [, sport, kind, id, sub] = m;
  if (kind === 'sets' && !sub && /^\d{4}(-\d{2})?$/.test(id)) return null;   // a year hub
  if (kind === 'players' && sub) return null;
  const key = kind === 'players' ? `player:${id}` : sub ? `subset:${id}/${sub}` : `set:${id}`;
  return sport ? `${sport}:${key}` : key;
}

// noindex on a page the price blocks say has nothing of ours on it. The build
// cannot decide this — it runs before the cron has priced anything — so it
// is decided here, from the same map that fills the slot, and a page that
// gains enough sales is indexed again without a rebuild.
export class RobotsNoindex {
  element(el) { el.setAttribute('content', 'noindex, follow'); }
}

// The sitemap, without the pages the price blocks leave unpriced: a URL Google
// is invited to index and then told not to is a contradictory signal.
// Pages offered to search no longer (owner, Oct 2026, from Search Console's
// last 3 months): 1,000 pages had impressions, nearly all player pages and
// main set pages. These kinds earned close to nothing and only spread
// Google's attention thinner:
//   /sets/<product>/<insert>/   164 pages, 3 with a click
//   /basketball/, /baseball/    216 pages, none in the top 1,000 (still in testing)
//   /players/mystery-rookie*    placeholder names, not players
// They stay up for anyone who follows a link: noindex, and out of the sitemap.
export function prunedPath(path) {
  const p = String(path || '');
  // Except a page Google has actually sent clicks to (search-earners.js).
  if (isEarner(p)) return false;
  if (/^\/sets\/[^/]+\/[^/]+\/?$/.test(p) && !/\.(css|js|json)$/.test(p)) return true;
  if (/^\/(basketball|baseball)(\/|$)/.test(p)) return true;
  if (/^\/players\/mystery-rookie(-\d+)?\/?$/.test(p)) return true;
  return false;
}
// Old addresses Google still shows that are another player's page under a
// longer or misspelt name. Most served the app's home page with a 200.
export const SEARCH_CONSOLE_REDIRECTS = {
  'garrett-wilson-ohio-state-buckeyes': 'garrett-wilson',
  'jaxon-smith-njigba-ohio-state-buckeyes': 'jaxon-smith-njigba',
  'bijan-robinson-texas-longhorns': 'bijan-robinson',
  'aidan-hutchinson-michigan-wolverines': 'aidan-hutchinson',
  'breece-hall-iowa-state-cyclones': 'breece-hall',
  'audric-estim': 'audric-estime',
  // Nov 2026, from Search Console's Sep-Oct pages: more of the same, still
  // showing in search for another player's page.
  'devon-achane-3': 'devon-achane',
  'john-metchie-i': 'john-metchie-iii',
  'ahmad-sauce-gardner': 'sauce-gardner',
  'ahmad-sauce-gardner-2': 'sauce-gardner',
  'marshall-faulk-st-louis-rams': 'marshall-faulk',
  'clinton-portis-washington-redskins': 'clinton-portis',
  'chris-olave-ohio-state-buckeyes': 'chris-olave',
  'drake-london-usc-trojans': 'drake-london',
  'kayvon-thibodeaux-oregon-ducks': 'kayvon-thibodeaux',
  'quentin-johnston-tcu-horned-frogs': 'quentin-johnston',
  'bryce-young-alabama-crimson-tide': 'bryce-young',
  'derek-stingley-jr-lsu-tigers': 'derek-stingley-jr',
};

// A set from this season that has not sold enough to be priced yet (Dec 2026).
// Collectors look for a checklist the week it comes out, before there are any
// sales to show: 2026 Prizm and Immaculate were hidden from Google on release
// day. Football set pages only; a season's sets stay "new" until the end of
// the next July. Not the one-school OnIt sets, which are thin. The page still
// carries no ads until it has prices.
export function newRelease(path, now = Date.now()) {
  const m = String(path || '').match(/^\/sets\/(\d{4})-(?!\d{2}-)([a-z0-9-]+)\/?$/);
  if (!m || /^onit-/.test(m[2])) return false;
  const d = new Date(now);
  return +m[1] >= d.getUTCFullYear() - (d.getUTCMonth() < 7 ? 1 : 0);
}

// Google is asked to list only our best pages (google-pages.js, owner, Jan
// 2027). The rest stay open to every other search engine, so this names
// Googlebot and nobody else. New releases are let in on their own.
export const heldFromGoogle = (path, now) => !forGoogle(path) && !newRelease(path, now);
export class GooglebotNoindex {
  element(el) { el.after('\n  <meta name="googlebot" content="noindex, follow" />', { html: true }); }
}

export function filterSitemap(xml, blocks, now) {
  const pages = (blocks && blocks.pages) || {};
  if (!Object.keys(pages).length) {                  // no map: only the pruning
    return xml.replace(/[ \t]*<url>[\s\S]*?<\/url>\s*/g, (entry) => {
      const loc = (entry.match(/<loc>([^<]+)<\/loc>/) || [])[1] || '';
      try { const p = new URL(loc).pathname; return prunedPath(p) || heldFromGoogle(p, now) ? '' : entry; } catch (_) { return entry; }
    });
  }
  return xml.replace(/[ \t]*<url>[\s\S]*?<\/url>\s*/g, (entry) => {
    const loc = (entry.match(/<loc>([^<]+)<\/loc>/) || [])[1] || '';
    let path = '';
    try { path = new URL(loc).pathname; } catch (_) { return entry; }
    if (prunedPath(path) || heldFromGoogle(path, now)) return '';
    const key = pricedPageKey(path);
    return key && !pages[key] && !isEarner(path) && !newRelease(path, now) ? '' : entry;
  });
}

// Take the ad tag back off a page that turned out to have nothing to say.
//
// The generated pages are built from one template over checklist data, and
// the thing that makes any given one worth reading is its price block — our
// own sold data, which no other site has. A page whose block came back empty
// did not clear MIN_SALES/MIN_CARDS, so what remains is the template: a
// reformatted checklist. Google's scaled-content policy is aimed exactly at
// many pages that carry advertising and no material information beyond the
// substitutions, so those pages should not carry advertising.
//
// The build already gates the tag on whether a page is INDEXABLE. That is a
// different question from whether it has anything on it, and this is the
// stricter half: indexable AND priced.
export class AdTagRemover {
  constructor() { this.removed = 0; }
  element(el) {
    const src = el.getAttribute('src') || el.getAttribute('data-ad-src') || '';
    if (!src.includes('adsbygoogle.js')) return;
    el.remove();
    this.removed++;
  }
}

// The hand-placed units' boxes (build-landing-pages.js withAdSlots), taken
// off wherever the AdSense script is: without it a box is only an empty
// "Advertisement" label holding open a gap in the page.
export class AdSlotRemover {
  constructor() { this.removed = 0; }
  element(el) { el.remove(); this.removed++; }
}

// A priced player page's title and description, with its median in them
// (price-block-core pricedHead). The <title> text can arrive in several
// chunks, so it is gathered and written back once at the end; the text is
// raw page source, entities and all, which is what pricedHead expects.
export class PricedTitle {
  constructor(summary, pricedHead) { this.summary = summary; this.pricedHead = pricedHead; this.buf = ''; }
  text(t) {
    this.buf += t.text;
    if (!t.lastInTextNode) { t.remove(); return; }
    t.replace(this.pricedHead(this.summary, this.buf, '').title, { html: true });
  }
}
export class PricedMeta {
  constructor(summary, pricedHead, field) { this.summary = summary; this.pricedHead = pricedHead; this.field = field; }
  element(el) {
    const was = el.getAttribute('content');
    if (!was) return;
    const head = this.field === 'title'
      ? this.pricedHead(this.summary, was, '') : this.pricedHead(this.summary, '', was);
    if (head[this.field] !== was) el.setAttribute('content', head[this.field]);
  }
}

// The retired-player-slug map, loaded once per isolate.
//
// Cached in module scope rather than fetched per request: a player page is the
// most-visited kind of page on the site and this would otherwise put an extra
// asset fetch in front of every one of them. The file is a few hundred bytes
// and changes only when a build merges another pair of spellings.
//
// A failure to load is cached as an empty map, not retried per request. If the
// file is missing, the right behaviour is to serve the pages normally rather
// than to hammer the asset binding on every hit.
// The generated pages the build actually wrote (owner, Oct 2026: capped at
// 4,000 of what used to be 66,000). Any other address under /players/,
// /sets/ or /teams/ would get the app shell from the asset fallback with a
// 200 (a soft 404, ad tag and all), so it answers a real 404 instead. Read once
// per isolate; a deploy brings new isolates. If the list cannot be read, every
// address is let through, as before.
const GENERATED_PAGE = /^(?:(?:\/(?:basketball|baseball))?\/(?:sets|players|teams)|\/rookies)\/(?:[^.]*)$/;
export function generatedPagePath(pathname) {
  const p = String(pathname || '');
  if (!GENERATED_PAGE.test(p)) return null;
  return p.endsWith('/') ? p : p + '/';
}
let _builtPages = null;
async function builtPages(env) {
  if (_builtPages) return _builtPages;
  try {
    const resp = await env.ASSETS.fetch(new Request('https://assets.local/data/built-pages.json'));
    const ct = resp.headers.get('content-type') || '';
    if (resp.ok && /json/i.test(ct)) {
      const list = await resp.json();
      if (Array.isArray(list) && list.length) _builtPages = new Set(list);
    }
  } catch (_) { /* unreadable: let everything through */ }
  return _builtPages;
}
// IndexNow for the pages whose prices changed in today's build (owner, Nov
// 2026). Only pages the site builds (a priced key can name a page that is not
// built, which answers 404), football first by the order given, at most
// INDEXNOW_DAILY_MAX a day. The key file is public/<key>.txt.
const INDEXNOW_KEY = '6d4386f41690944fb4fc16656b8290bb';
const INDEXNOW_DAILY_MAX = 2000;
export async function indexNowChanged(env, paths, { fetchFn = fetch, site = 'https://thecardhuddle.com' } = {}) {
  const built = await builtPages(env);
  if (!built) return { ok: false, reason: 'no built-pages list' };
  const urls = [...new Set(paths)].filter(p => built.has(p)).slice(0, INDEXNOW_DAILY_MAX).map(p => site + p);
  if (!urls.length) return { ok: true, submitted: 0 };
  const resp = await fetchFn('https://api.indexnow.org/IndexNow', {
    method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ host: new URL(site).host, key: INDEXNOW_KEY, keyLocation: `${site}/${INDEXNOW_KEY}.txt`, urlList: urls }),
  });
  console.log(`[IndexNow] ${urls.length} pages with moved prices: HTTP ${resp.status}`);
  return { ok: resp.status === 200 || resp.status === 202, submitted: urls.length, status: resp.status };
}

export async function isUnbuiltPage(env, pathname) {
  const p = generatedPagePath(pathname);
  if (!p) return false;
  const built = await builtPages(env);
  return !!(built && !built.has(p));
}

let _playerRedirects = null;
async function playerRedirect(env, slug) {
  if (!slug) return null;
  if (_playerRedirects === null) {
    _playerRedirects = {};
    try {
      if (env.ASSETS) {
        const resp = await env.ASSETS.fetch(new Request('https://assets.local/data/players/redirects.json'));
        // A 200 is not proof of existence here either — single-page-application
        // fallback serves index.html for a missing asset, and parsing that as
        // JSON throws. Check the type before trusting it.
        const ct = resp && resp.headers.get('content-type') || '';
        if (resp && resp.ok && /json/i.test(ct)) _playerRedirects = await resp.json();
      }
    } catch (err) {
      console.error('player redirects unavailable:', err && err.message);
    }
  }
  const to = _playerRedirects[slug];
  // Never redirect a slug onto itself; a self-referential entry would be an
  // infinite loop served as a 301.
  return (to && to !== slug) ? to : null;
}

export default {
  async fetch(request, env, ctx) {
    // Expose ctx.waitUntil to the DB layer so KV writes can extend the
    // request's lifetime past the response — Cloudflare Workers terminate
    // unawaited I/O when the response is sent, which was silently
    // dropping every register/saveData call and making accounts vanish
    // on the next cold start (or every deploy).
    if (ctx && typeof ctx.waitUntil === 'function') {
      globalThis.__kvWaitUntil = (promise) => {
        try { ctx.waitUntil(promise); } catch (_) { /* already finalized */ }
      };
    }
    try {
      const url = new URL(request.url);
      const visitorKind = _countVisitor(request, url, env, ctx);
      // SEO-tool crawlers (traffic-core.js BLOCKED_BOTS): nothing but
      // robots.txt, which tells the honest ones to stay away.
      if (visitorKind === 'blockedBot' && url.pathname !== '/robots.txt') {
        return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } });
      }
      if (url.pathname === '/api/debug/visitors') return await visitorsReport(request, url, env);

      // Canonical host: www -> apex, keeping the path and query.
      //
      // This is a backstop, not the primary mechanism. Cloudflare Redirect
      // Rules run ahead of Workers, so when the dashboard rule fires the
      // request never reaches this line. It exists for when it doesn't:
      // www.thecardhuddle.com/ads.txt did not serve the file while the apex
      // did, which is the signature of a redirect that drops the path — every
      // www URL landing on the homepage. AdSense reads that as a missing
      // ads.txt, and every deep link shared with a www prefix silently goes to
      // the front page instead of the thing it named.
      //
      // The apex is derived from the request host rather than SITE_URL so this
      // behaves the same on a preview deployment as in production.
      //
      // 301 for GET/HEAD; 308 for anything else, because a 301 lets the client
      // turn a POST into a GET and silently drop its body.
      if (url.hostname.startsWith('www.')) {
        url.hostname = url.hostname.slice(4);
        const permanent = (request.method === 'GET' || request.method === 'HEAD') ? 301 : 308;
        return Response.redirect(url.toString(), permanent);
      }

      // One of One's daily packs hold every prompt's valid answers, and the
      // prompts of days that have not started. The game reads them through
      // the assets binding (server.js _gamePackRaw); a browser never gets one.
      if (isGamePackPath(url.pathname)) return notFoundResponse();

      // Saved sold-listing photos. The cron copies each eBay photo into R2
      // before eBay purges it (~90 days after the sale); when a page's eBay
      // image stops loading, app.js asks here for the copy. Answered straight
      // from R2 and cached at the edge for a year: the copy of a sold card's
      // photo never changes. Only eBay image addresses are looked up, so this
      // cannot be used to fetch or probe anything else.
      // Article photos, uploaded from the admin editor (server.js
      // /api/admin/news/image) into R2 under news/. Named by content, so
      // cached for good.
      if (url.pathname.startsWith('/news/img/') && env.PHOTOS && (request.method === 'GET' || request.method === 'HEAD')) {
        const name = url.pathname.slice('/news/img/'.length);
        if (!/^[a-f0-9]{20}\.(webp|jpg|png)$/.test(name)) return new Response('Not found', { status: 404 });
        const obj = await env.PHOTOS.get('news/' + name);
        if (!obj) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'public, max-age=60' } });
        return new Response(request.method === 'HEAD' ? null : obj.body, { status: 200, headers: {
          'Content-Type': (obj.httpMetadata && obj.httpMetadata.contentType) || 'image/webp',
          'Cache-Control': 'public, max-age=31536000, immutable' } });
      }
      // Bounty Board card photos (server.js /api/bounties-photo), under
      // bounty/ in R2, named by content.
      if (url.pathname.startsWith('/bounty/img/') && env.PHOTOS && (request.method === 'GET' || request.method === 'HEAD')) {
        const name = url.pathname.slice('/bounty/img/'.length);
        if (!/^[a-f0-9]{24}\.jpg$/.test(name)) return new Response('Not found', { status: 404 });
        const obj = await env.PHOTOS.get('bounty/' + name);
        if (!obj) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'public, max-age=60' } });
        return new Response(request.method === 'HEAD' ? null : obj.body, { status: 200, headers: {
          'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable' } });
      }
      // Shared price images (server.js /api/share), under share/ in R2,
      // named by content: the preview picture a shared /s/<id> link shows.
      if (url.pathname.startsWith('/s/') && url.pathname.endsWith('.png') && env.PHOTOS && (request.method === 'GET' || request.method === 'HEAD')) {
        const name = url.pathname.slice('/s/'.length);
        if (!/^[a-f0-9]{16}\.png$/.test(name)) return new Response('Not found', { status: 404 });
        const obj = await env.PHOTOS.get('share/' + name);
        if (!obj) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'public, max-age=60' } });
        return new Response(request.method === 'HEAD' ? null : obj.body, { status: 200, headers: {
          'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable' } });
      }
      // Business card photos for eBay listings (server.js _bizStorePhoto),
      // under biz/ in R2, named by content.
      if (url.pathname.startsWith('/biz/img/') && env.PHOTOS && (request.method === 'GET' || request.method === 'HEAD')) {
        const name = url.pathname.slice('/biz/img/'.length);
        if (!/^[a-f0-9]{24}\.jpg$/.test(name)) return new Response('Not found', { status: 404 });
        const obj = await env.PHOTOS.get('biz/' + name);
        if (!obj) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'public, max-age=60' } });
        return new Response(request.method === 'HEAD' ? null : obj.body, { status: 200, headers: {
          'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable' } });
      }
      if (url.pathname === '/api/photo' && (request.method === 'GET' || request.method === 'HEAD')) {
        return servePhoto(request, env, ctx, url);
      }

      // Retired player URLs -> the page that absorbed them.
      //
      // Twelve players had two pages each because two checklists spelled the
      // name differently — "Ja’Marr Chase" with a curly apostrophe in one and
      // "Ja'Marr Chase" with a straight one in another, "D.K. Metcalf" against
      // "DK Metcalf". The build now folds them, which removes the smaller URL.
      //
      // Without this, that removal is invisible and wrong: not_found_handling
      // is single-page-application, so /players/cj-stroud-2/ would return the
      // SPA shell with a 200. A crawler sees a live page, keeps it indexed, and
      // the duplicate never actually goes away. /players/cj-stroud-2/ is in the
      // current sitemap, so this is not hypothetical.
      //
      // The map is generated by build-landing-pages.js from the merge itself
      // rather than typed here, so it cannot fall out of step with the pages.
      // The partner program moved to /affiliate (owner, Dec 2026): one page
      // that sells the program and, for partners, is their dashboard.
      if (/^\/partners(\.html)?\/?$/.test(url.pathname)) {
        url.pathname = '/affiliate';
        return Response.redirect(url.toString(), 301);
      }
      if (url.pathname.startsWith('/players/')) {
        const slug = url.pathname.split('/')[2] || '';
        const to = SEARCH_CONSOLE_REDIRECTS[slug] || await playerRedirect(env, slug);
        if (to) {
          url.pathname = `/players/${to}/`;
          return Response.redirect(url.toString(), 301);
        }
      }

      // Live presence WebSocket for The Floor — upgrade goes straight to the
      // single global FloorRoom Durable Object, bypassing the Express path
      // (Express can't speak the WebSocket upgrade protocol).
      if (url.pathname === '/api/floor/ws') {
        if (request.headers.get('Upgrade') !== 'websocket') {
          return new Response('Expected a WebSocket upgrade', { status: 426 });
        }
        if (!env.FLOOR_ROOM) {
          return new Response('Presence not available', { status: 503 });
        }
        const id = env.FLOOR_ROOM.idFromName('global');
        return env.FLOOR_ROOM.get(id).fetch(request);
      }

      // Per-user real-time DM inbox WebSocket. Authenticate the token → username
      // (so you can only subscribe to your own inbox) before routing to the
      // UserInbox DO keyed by that username.
      if (url.pathname === '/api/dm/ws') {
        if (request.headers.get('Upgrade') !== 'websocket') {
          return new Response('Expected a WebSocket upgrade', { status: 426 });
        }
        if (!env.USER_INBOX) return new Response('Messaging not available', { status: 503 });
        let user = null;
        try {
          const { getSessionUserByToken } = await init(env);
          user = getSessionUserByToken && getSessionUserByToken(url.searchParams.get('token'));
        } catch (_) { /* fall through to 401 */ }
        if (!user) return new Response('Unauthorized', { status: 401 });
        return env.USER_INBOX.get(env.USER_INBOX.idFromName(user)).fetch(request);
      }

      // Server-rendered routes. These are NOT assets: /news pages are built
      // from stored articles on each request so a crawler is served real
      // markup rather than the SPA shell, which is the entire point of having
      // them — an empty <div id="app"> ranks for nothing.
      const SERVER_RENDERED = /^\/(news(\/|$)|sitemap-news\.xml$|s\/[a-f0-9]{16}$)/;

      // Static files and SPA fallback — served by Cloudflare ASSETS binding.
      // ANY other non-/api request goes here, including bot scans like
      // /wp-admin/*, so we never let the Express init path run for them.
      if (!url.pathname.startsWith('/api/') && !SERVER_RENDERED.test(url.pathname)) {
        if (env.ASSETS) {
          try {
            const resp = await env.ASSETS.fetch(request);
            if (url.pathname === '/sitemap.xml' && resp.status === 200) {
              try {
                const xml = filterSitemap(await resp.text(), await priceBlocks(env));
                return new Response(xml, { status: 200, headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
              } catch (smErr) {
                console.error('sitemap filter skipped:', smErr && smErr.message);
                return env.ASSETS.fetch(request);
              }
            }
            // Never let HTML (index.html + the SPA fallback) be cached: it
            // carries the ?v= references to app.js/style.css, so a
            // stale copy pins the browser to old code and silently swallows
            // every deploy. The public/_headers no-cache rule is NOT reliably
            // applied when assets are fetched through the worker binding
            // (run_worker_first), so enforce it here.
            const ct = resp.headers.get('content-type') || '';
            if (ct.includes('text/html')) {
              // HTML came back for a path that has no business returning any,
              // which means this is the SPA fallback rather than a page. Answer
              // 404 with no ad tag instead of 200 with one.
              if (resp.status === 200 && !isKnownHtmlPath(url.pathname)) {
                return notFoundResponse();
              }
              // A generated page the build did not write (see builtPages).
              if (resp.status === 200 && await isUnbuiltPage(env, url.pathname)) {
                return notFoundResponse();
              }
              const h = new Headers(resp.headers);
              h.set('Cache-Control', 'no-cache, no-store, must-revalidate');
              h.set('Pragma', 'no-cache');
              h.set('Expires', '0');
              // A generated page with no price block of its own: noindex.
              // Only when the map loaded, as for the ad tag below: an empty
              // map is a KV failure, and de-indexing the site over one would
              // be far worse than an unpriced page staying in for a day.
              let unpriced = false, hideFromSearch = false;
              if (resp.status === 200) {
                const key = pricedPageKey(url.pathname);
                if (key) {
                  try {
                    const blocks = await priceBlocks(env);
                    unpriced = !!(blocks && Object.keys(blocks.pages).length && !blocks.pages[key]);
                    // Searchable all the same if Google already sends it clicks
                    // (search-earners.js) or the set is a new release; the ad
                    // tag still follows the prices.
                    hideFromSearch = unpriced && !isEarner(url.pathname) && !newRelease(url.pathname);
                  } catch (_) { unpriced = false; }
                }
              }
              const pruned = resp.status === 200 && prunedPath(url.pathname);
              if (hideFromSearch || pruned) h.set('X-Robots-Tag', 'noindex, follow');
              const notForGoogle = resp.status === 200 && !hideFromSearch && !pruned && heldFromGoogle(url.pathname);
              if (notForGoogle) h.set('X-Robots-Tag', 'googlebot: noindex, follow');
              let out = new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: h });
              if (notForGoogle) out = new HTMLRewriter().on('meta[name="robots"]', new GooglebotNoindex()).transform(out);
              if (hideFromSearch || pruned) out = new HTMLRewriter().on('meta[name="robots"]', new RobotsNoindex()).transform(out);

              // Fill the sold-price block on checklist and player pages.
              //
              // Only those two prefixes, and only on a 200: the SPA fallback
              // answers 200 for unknown paths too, and running the rewriter
              // over every HTML response on the site would put a parser in
              // front of the app shell for no gain.
              //
              // Wrapped in its own try. A failure here must degrade to the
              // page as it is today — the slot simply stays empty — rather
              // than turning a working page into a 502 over a missing price.
              if (resp.status === 200 && /^\/(sets|players|rookies)\//.test(url.pathname)) {
                try {
                  const { renderPriceBlock, pricedHead } = await init(env);
                  if (renderPriceBlock) {
                    const blocks = await priceBlocks(env);
                    if (blocks && Object.keys(blocks.pages).length) {
                      const rw = new HTMLRewriter()
                        .on('div[data-price-key]', new PriceSlotFiller(blocks, renderPriceBlock));
                      // A player page with prices says the median in its
                      // search title too (owner, Oct 2026). Set pages keep
                      // theirs: a whole product's median is a weaker answer.
                      const pkey = priceKeyForPath(url.pathname);
                      const summary = pkey && pkey.startsWith('player:') && blocks.pages[pkey];
                      if (summary && pricedHead) {
                        rw.on('title', new PricedTitle(summary, pricedHead))
                          .on('meta[property="og:title"]', new PricedMeta(summary, pricedHead, 'title'))
                          .on('meta[name="description"]', new PricedMeta(summary, pricedHead, 'description'))
                          .on('meta[property="og:description"]', new PricedMeta(summary, pricedHead, 'description'));
                      }
                      // No price block for this URL means the page is the bare
                      // template, so the ad tag comes off with it. Only when the
                      // map actually loaded — an empty map is a KV failure, and
                      // stripping every ad on the site over one would be a far
                      // worse outcome than serving a page unpriced.
                      const key = priceKeyForPath(url.pathname);
                      if (key && !blocks.pages[key]) {
                        rw.on('script[src], script[data-ad-src]', new AdTagRemover());
                        rw.on('div.lp-ad', new AdSlotRemover());
                      }
                      // Each card's own price in the checklist (Dec 2026).
                      const { priceCardCore } = await init(env);
                      if (priceCardCore && url.pathname.startsWith('/rookies/')) {
                        rw.on('div[data-rookie-class]', new RookieClassFiller(blocks, priceCardCore));
                      }
                      const list = await cardPriceList(env, priceCardCore, cardListKeyForPath(url.pathname));
                      if (list) {
                        const filler = new CardPriceFiller(list, priceCardCore);
                        rw.on('ul.lp-cards li[data-ck]', filler).on('ul.lp-cards li[data-ck] > a', filler);
                      }
                      out = rw.transform(out);
                    }
                  }
                } catch (priceErr) {
                  console.error('price block injection skipped:', priceErr && priceErr.message);
                }
              }
              // Our articles about this player, under the prices (Dec 2026).
              const newsSlug = resp.status === 200 && (/^\/players\/([a-z0-9-]+)\/?$/.exec(url.pathname) || [])[1];
              if (newsSlug) {
                try {
                  const { newsForPlayerHtml } = await init(env);
                  const html = newsForPlayerHtml ? newsForPlayerHtml(newsSlug) : '';
                  const { renderSpotlight } = await init(env);
                  const spot = (await playerSpots(env))[newsSlug];
                  const top = spot && renderSpotlight ? renderSpotlight(spot, spot.name) : '';
                  if (html || top) out = new HTMLRewriter().on('div[data-price-key]', { element(el) { if (top) el.before(top, { html: true }); if (html) el.after(html, { html: true }); } }).transform(out);
                } catch (newsErr) {
                  console.error('news links skipped:', newsErr && newsErr.message);
                }
              }
              if (stripsTags(visitorKind, request.headers.get('user-agent'))) {
                out = new HTMLRewriter().on('script[src], script[data-ga], script[data-ad-src]', new BotTagRemover())
                  .on('div.lp-ad', new AdSlotRemover()).transform(out);
              }
              return out;
            }
            return resp;
          } catch (assetErr) {
            console.error('ASSETS.fetch failed:', assetErr && assetErr.stack || assetErr);
            return new Response('Static asset fetch failed: ' + String(assetErr && assetErr.message || assetErr), { status: 502 });
          }
        }
        // No ASSETS binding — diagnostic 500 with what env DID have, so we
        // don't ship a silent "Not Found" that looks like a routing bug.
        const envKeys = Object.keys(env || {}).join(', ') || '(none)';
        return new Response(
          'ASSETS binding missing on this worker. Available env keys: ' + envKeys +
          '. Check that wrangler.toml [assets] block deployed correctly.',
          { status: 500, headers: { 'content-type': 'text/plain' } }
        );
      }

      // API routes — handled by Express
      let app;
      try {
        ({ app } = await init(env));
      } catch (initErr) {
        console.error('Worker init failed:', initErr && initErr.stack || initErr);
        return new Response(
          JSON.stringify({ error: 'Server initialization failed', detail: String(initErr && initErr.message || initErr) }),
          { status: 500, headers: { 'content-type': 'application/json' } }
        );
      }

      const bodyBuffer = ['GET', 'HEAD'].includes(request.method)
        ? null
        : Buffer.from(await request.arrayBuffer());

      // Must `await` here — `return expressToFetch(...)` would hand the raw
      // promise back to Cloudflare, so any rejection from inside Express
      // would surface as Cloudflare's HTML "Worker threw exception" page
      // instead of landing in our JSON outerErr catch below.
      // One of One: a visitor the tally takes for a program can still play,
      // but the round is left out of the day's counts, so it cannot move
      // anyone else's rarity (server.js /api/game/next reads the header).
      // Set here because only the Worker sees what kind of visitor this is;
      // a header the caller sent themselves is dropped first.
      let apiRequest = request;
      // Partner visitor rewards (server.js partnerVisitCheck) count only a
      // search the tally takes for a person. Set here, as only the Worker
      // knows; a header the caller sent is replaced.
      // The live eBay searches read it too (server.js EBAY_LIVE_PATHS).
      // So does the visit count, which leaves automated visitors out.
      if (url.pathname === '/api/search' || url.pathname === '/api/growth/visit' || EBAY_LIVE_PATHS.has(url.pathname.toLowerCase().replace(/\/+$/, ''))) {
        const h = new Headers(request.headers);
        h.set('x-visitor-kind', String(visitorKind || ''));
        h.set('x-visitor-country', String((request.cf && request.cf.country) || ''));
        // From the address, never from `request`: its body was read into
        // bodyBuffer above, and copying a read request throws. That lost
        // every visit from Dec 30, 18:22 UTC to Dec 31, 2026.
        apiRequest = new Request(request.url, { method: request.method, headers: h });
      }
      if (url.pathname === '/api/game/next') {
        const h = new Headers(request.headers);
        h.delete('x-game-uncounted');
        if (NO_TAGS_FOR.has(visitorKind)) h.set('x-game-uncounted', '1');
        apiRequest = new Request(request.url, { method: request.method, headers: h });
      }
      const apiResp = await expressToFetch(app, apiRequest, bodyBuffer);

      // Real-time DM fan-out: after Express persists a DM, push it to the
      // recipient's and sender's UserInbox DOs so their open sockets get it
      // instantly. Done out-of-band (waitUntil) so it never delays the reply.
      if (env.USER_INBOX && request.method === 'POST' && url.pathname === '/api/dm/send' && apiResp.status === 200) {
        const deliver = (async () => {
          try {
            let recipient = '';
            try { recipient = String(JSON.parse(bodyBuffer.toString('utf8')).to || '').toLowerCase(); } catch (_) { /* no body */ }
            const out = await apiResp.clone().json();
            const message = out && out.message;
            if (!message || !recipient) return;
            const post = (user, withUser) => env.USER_INBOX.get(env.USER_INBOX.idFromName(user))
              .fetch('https://inbox/notify', { method: 'POST', body: JSON.stringify({ message, with: withUser }) });
            await Promise.allSettled([post(recipient, message.from), post(message.from, recipient)]);
          } catch (e) { console.error('[worker] DM fan-out failed:', e && e.message); }
        })();
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(deliver); else await deliver;
      }
      return apiResp;
    } catch (outerErr) {
      console.error('Worker fetch crashed:', outerErr && outerErr.stack || outerErr);
      return new Response(
        JSON.stringify({ error: 'Worker exception', detail: String(outerErr && outerErr.message || outerErr) }),
        { status: 500, headers: { 'content-type': 'application/json' } }
      );
    }
  },

  // Cron Trigger entry point. setInterval/setTimeout don't persist across
  // Workers' request-scoped isolates, so the in-process loops in server.js are
  // Node-only — here Cloudflare's scheduler drives the same work: price-alert
  // checks and the scan-lead email drip. connectDB(env) (via init) re-preloads
  // KV each invocation; waitUntil keeps the isolate alive until both finish so
  // their KV writes flush.
  async scheduled(event, env, ctx) {
    // The same waitUntil binding fetch() installs, and for the same reason —
    // it was missing here.
    //
    // cachePut() in db.js is fire-and-forget by design: it never returns its
    // KV promise, it hands it to globalThis.__kvWaitUntil so the runtime keeps
    // the invocation alive until the write lands. Only fetch() ever set that,
    // so every KV write made from the cron was a floating promise. The outer
    // waitUntil below keeps the isolate alive while the async body runs, but
    // the body does not await those writes, so they could be cancelled the
    // moment it returned.
    //
    // Worse than simply unset: globalThis persists across invocations in a
    // warm isolate, so a cron running after a request would find the PREVIOUS
    // request's ctx still installed, call waitUntil on a finalized context,
    // throw, and get swallowed by the try/catch inside cachePut. Whether a
    // cron KV write survived came down to what else had recently run in the
    // same isolate — which is why it looked intermittent rather than broken.
    //
    // Overwriting it with this invocation's ctx is what makes the caught-up
    // marker, the price-block attempt marker and the D1 usage counters
    // durable; all three are gates that cost real money when they silently
    // fail to persist.
    if (ctx && typeof ctx.waitUntil === 'function') {
      globalThis.__kvWaitUntil = (promise) => {
        try { ctx.waitUntil(promise); } catch (_) { /* already finalized */ }
      };
    }
    ctx.waitUntil((async () => {
      try {
        const { buildPlayerSpotlights, playerSpotlightsDue, checkAlerts, processScanLeadDrip, backfillPlayerAliases, archiveListingPhotos, buildPriceBlocks, warmSoldStats, warmMarket, checkCollectionHealth, sendMarketDigest, warmParallelLadder, parallelLadderMissing, runEstimatorBacktest, priceBlocksMissing, flushD1Usage, flushTraffic, bizRevalueAll, collectionWeekly, bountyTick, auctionPilotTick } = await init(env);
        // The auction watcher pilot (owner, Nov 2026): a few auctions watched
        // to their end each tick, kept apart from the site's sales. First in
        // the tick: after the heavy jobs D1 answered "overloaded" (28 Nov),
        // and its handful of small writes is no burden at the start. Isolated
        // like the rest; AUCTION_PILOT=off stops it.
        if (typeof auctionPilotTick === 'function') {
          await auctionPilotTick()
            .then(r => console.log('[Cron] auction pilot', JSON.stringify(r)))
            .catch(err => console.error('[Cron] auction pilot failed:', err && err.message || err));
        } else {
          console.error('[Cron] auctionPilotTick missing from init() — not wired through');
        }

        // Fills the canonical-name table a slice at a time. Isolated like the
        // others: if it fails the alert checks still run, and the index simply
        // stays on its old grouping until the table is populated.
        //
        // Hourly, not every tick, because D1 bills rows written and the free
        // tier allows 100,000 a day. This cron fires every 15 minutes, so at
        // ALIAS_BACKFILL_BATCH = 1200 the backfill alone wrote
        //
        //   1200 x 96 = 115,200 rows/day
        //
        // which is over the limit before a single sale is ingested — and
        // Cloudflare counts index updates too, so the real figure was higher
        // again. That is what took the account over and made D1 refuse writes.
        // Once an hour is 1200 x 24 = 28,800, which leaves the ingestion the
        // rest of the budget. The only cost is that the initial fill takes
        // longer, and the index simply keeps its old grouping until then.
        //
        // The gate is the scheduled time rather than stored state: it needs no
        // read, cannot drift, and a missed tick is picked up an hour later.
        const scheduledAt = new Date(event.scheduledTime || Date.now());
        const aliasTick = scheduledAt.getUTCMinutes() < 15;
        if (typeof backfillPlayerAliases === 'function') {
          // Skipped ticks are deliberately silent — logging four times an hour
          // about work not done is how real signal gets lost.
          // Every 6 hours (Oct 2026), not hourly: each run scans the sales
          // table (~4M rows read), ~100M a day hourly, for new name spellings
          // that can wait a few hours.
          if (aliasTick && scheduledAt.getUTCHours() % 6 === 0) {
            await backfillPlayerAliases().catch(err => console.error('[Cron] alias backfill failed:', err && err.message || err));
          }
        } else {
          // Silence here once cost a day of the alias table never being
          // created: the job was exported from server.js and called below, but
          // init()'s whitelist did not pass it through, and the guard turned
          // that into a no-op with no trace anywhere.
          console.error('[Cron] backfillPlayerAliases missing from init() — not wired through');
        }
        // Copy listing photos into R2 before eBay purges them. Every tick,
        // not hourly like the alias backfill: this one is racing a deadline
        // (eBay drops images at roughly 90 days, the oldest sales are ~42 days
        // old) and it writes to R2, which is metered separately from D1 and
        // nowhere near its limits.
        //
        // Isolated like the others. If it throws, the alert checks still run —
        // photos are worth having, and they are not worth an alert going
        // unsent for.
        if (typeof archiveListingPhotos === 'function') {
          await archiveListingPhotos().catch(err => console.error('[Cron] photo archive failed:', err && err.message || err));
        } else {
          console.error('[Cron] archiveListingPhotos missing from init() — not wired through');
        }

        // Rebuild the price blocks that ~950 landing pages render from.
        //
        // Once a day, not every tick. It is two full aggregate passes over the
        // sales table — the most expensive thing this cron does in D1 rows
        // read — and the numbers it produces are medians over a 45-day window,
        // which do not visibly move in fifteen minutes. Four times an hour
        // would cost ~96x the rows read to publish the same figures.
        //
        // 13:xx UTC (8 AM Eastern): an hour after The Card API collector's
        // 12:00 UTC run, so each morning's sales are priced the same morning
        // (owner, Nov 2026; was 04:xx, timed for the PC collector's nights). Same gating style as the alias backfill —
        // derived from the scheduled time, so it needs no stored state and a
        // missed run costs one day of staleness against a two-day KV TTL.
        if (typeof buildPriceBlocks === 'function') {
          // Or right now, if there is no map at all — see priceBlocksMissing().
          const due = (scheduledAt.getUTCHours() === 13 && aliasTick)
            || (typeof priceBlocksMissing === 'function' && await priceBlocksMissing().catch(() => false));
          if (due) {
            const r = await buildPriceBlocks().catch(err => {
              console.error('[Cron] price blocks failed:', err && err.message || err);
              return null;
            });
            if (r && !r.ok) console.error('[Cron] price blocks not built:', r.reason);
            // Bing (and every IndexNow engine) is told which pages' prices
            // moved today, so their copies stay as fresh as the page.
            if (r && r.ok && Array.isArray(r.changed) && r.changed.length) {
              await indexNowChanged(env, r.changed).catch(err => console.error('[Cron] indexnow failed:', err && err.message || err));
            }
          }
          // The player pages' "last 30 days", in a run the price build is not in.
          if (!due && typeof buildPlayerSpotlights === 'function' && await playerSpotlightsDue().catch(() => false)) {
            const s = await buildPlayerSpotlights().catch(err => ({ ok: false, reason: err && err.message || err }));
            console.log('[Cron] player spotlights:', JSON.stringify(s));
          }
        } else {
          console.error('[Cron] buildPriceBlocks missing from init() — not wired through');
        }

        // Rebuild the home-page boards — biggest sellers, movers, top sets.
        //
        // Once a day, alongside the price blocks, for the same reason and one
        // more. These were computed on demand behind a one-hour TTL, so every
        // hour some visitor paid for several passes over `sales` plus a JS
        // reduction, and waited with an empty home page while it ran. Four
        // periods on four separate keys meant that could be four people an
        // hour, and the one most likely to be caught by it is the first real
        // visitor after a quiet spell.
        //
        // Doing it here moves that cost to a moment when nobody is waiting.
        // The KV entries outlive the daily refresh (see SOLD_STATS_TTL), so a
        // missed run serves yesterday's figures rather than falling back to
        // computing on request, which is the slow path being removed.
        //
        // 14:xx UTC (9 AM Eastern) — an hour AFTER the price blocks, which run
        // an hour after the morning collection; deliberately not the same
        // tick. Both are heavy D1 jobs, and this one runs last in the handler,
        // so sharing a tick means that whenever the price-block build is slow
        // or the tick runs out of budget, the boards are the thing that silently
        // does not get rebuilt. They would then sit until the 48h TTL lapsed and
        // a visitor paid for them, which is the exact failure this removes.
        // Separate hours cost nothing and make the two jobs independent.
        if (typeof warmSoldStats === 'function') {
          if (scheduledAt.getUTCHours() === 14 && aliasTick) {
            const r = await warmSoldStats().catch(err => {
              console.error('[Cron] sold-stats warm failed:', err && err.message || err);
              return null;
            });
            if (r && !r.ok) console.error('[Cron] sold-stats not warmed:', r.reason);
          }
        } else {
          console.error('[Cron] warmSoldStats missing from init() — not wired through');
        }

        // The parallel ladder that prices a card's unsold parallels. Daily at
        // 06:xx UTC — its own hour, like the boards, so a slow run of one heavy
        // job never starves another — or right away when there is none.
        if (typeof warmParallelLadder === 'function') {
          // Every third day (Oct 2026): a build reads ~155M rows, and the
          // ratios between parallels move slowly.
          const ladderDay = Math.floor(scheduledAt.getTime() / 86400000) % 3 === 0;
          const due = (scheduledAt.getUTCHours() === 6 && aliasTick && ladderDay)
            || (typeof parallelLadderMissing === 'function' && await parallelLadderMissing().catch(() => false));
          if (due) {
            const r = await warmParallelLadder().catch(err => {
              console.error('[Cron] parallel ladder failed:', err && err.message || err);
              return null;
            });
            if (r && !r.ok) console.error('[Cron] parallel ladder not built:', r.reason);
          }
        } else {
          console.error('[Cron] warmParallelLadder missing from init() — not wired through');
        }

        // Rebuild any missing Market tab entry — whole-market index and basket
        // for each period — so the first visitor after a deploy does not wait
        // for the full query. Every tick, because it is six KV reads when
        // nothing is missing, plus any entry over 6 hours old (see warmMarket).
        if (typeof warmMarket === 'function') {
          await warmMarket().catch(err => console.error('[Cron] market warm failed:', err && err.message || err));
        } else {
          console.error('[Cron] warmMarket missing from init() — not wired through');
        }

        // Is the sales collector still collecting, at its usual volume, and
        // parsing as well as it was? Daily at 07:xx UTC, its own hour; emails
        // ALERT_EMAIL when the answer changes. See checkCollectionHealth.
        if (typeof checkCollectionHealth === 'function') {
          if (scheduledAt.getUTCHours() === 7 && aliasTick) {
            await checkCollectionHealth()
              .catch(err => console.error('[Cron] collection health failed:', err && err.message || err));
          }
        } else {
          console.error('[Cron] checkCollectionHealth missing from init() — not wired through');
        }

        // The estimator's backtest: how close estimates for unsold parallels
        // came to what they then sold for, and the settings that came closest
        // (see runEstimatorBacktest). Daily at 08:xx UTC, after the 06:xx
        // ladder it prices along, its own hour like the other heavy jobs.
        if (typeof runEstimatorBacktest === 'function') {
          if (scheduledAt.getUTCHours() === 8 && aliasTick) {
            const r = await runEstimatorBacktest().catch(err => {
              console.error('[Cron] estimator backtest failed:', err && err.message || err);
              return null;
            });
            if (r && !r.ok) console.error('[Cron] estimator backtest not run:', r.reason);
          }
        } else {
          console.error('[Cron] runEstimatorBacktest missing from init() — not wired through');
        }

        // Card Huddle for Business price alerts: re-prices each seller's stale
        // cards, a batch per tick, 12:xx-15:xx UTC (US morning), and pushes
        // any 15%+ market moves (server.js bizRevalueAll).
        if (typeof bizRevalueAll === 'function') {
          const h = scheduledAt.getUTCHours();
          if (h >= 12 && h <= 15 && aliasTick) {
            await bizRevalueAll().catch(err => console.error('[Cron] biz revalue failed:', err && err.message || err));
          }
        } else {
          console.error('[Cron] bizRevalueAll missing from init() — not wired through');
        }

        // The weekly Market Movers email (server.js sendMarketDigest). Every
        // tick: outside Monday 14:00+ UTC it returns without touching KV, and
        // inside it sends the next batches until the week's run is done.
        // Huddle+ trial reminders, 3 and 2 days before a trial ends (server.js
        // trialReminders). Hourly is plenty: each one is sent once.
        if (typeof trialReminders === 'function' && aliasTick) {
          const tr = await trialReminders().catch(err => { console.error('[Cron] trial reminders failed:', err && err.message || err); return null; });
          if (tr && tr.sent) console.log('[Cron] trial reminders sent:', tr.sent);
        }

        if (typeof sendMarketDigest === 'function') {
          const r = await sendMarketDigest().catch(err => {
            console.error('[Cron] market digest failed:', err && err.message || err);
            return null;
          });
          if (r && !r.ok) console.error('[Cron] market digest not sent:', r.reason);
        }

        // Bounty Board clock (server.js bountyTick): expiries, lapsed claims,
        // refunds and payouts every tick; collectors holding a newly wanted
        // card are told once an hour.
        if (typeof bountyTick === 'function') {
          await bountyTick({ notify: aliasTick }).catch(err => console.error('[Cron] bounty tick failed:', err && err.message || err));
        } else {
          console.error('[Cron] bountyTick missing from init() — not wired through');
        }

        // "Your collection this week" (server.js collectionWeekly). Every tick:
        // outside Monday 15:00+ UTC it returns at once, and inside it prices
        // the next collectors' cards until the week's run is done.
        if (typeof collectionWeekly === 'function') {
          await collectionWeekly().catch(err => console.error('[Cron] collection week failed:', err && err.message || err));
        } else {
          console.error('[Cron] collectionWeekly missing from init() — not wired through');
        }

        // Home-page boards with no current copy (a deploy changed the key, or
        // one was evicted) are built now rather than at 05:xx tomorrow. After
        // the market warm, which Players on the move reads from. Visitors are
        // served the last good boards meanwhile; see /api/sold-stats.
        if (typeof warmSoldStats === 'function') {
          await warmSoldStats({ onlyMissing: true })
            .catch(err => console.error('[Cron] sold-stats gap warm failed:', err && err.message || err));
        }

        // Persist the D1 usage tally. Last, so it captures everything the
        // tick did, and cheap: one KV write per tick rather than per query.
        if (typeof flushD1Usage === 'function') {
          await flushD1Usage().catch(err => console.error('[Cron] d1 usage flush failed:', err && err.message || err));
        }

        // Persist the request tally, for the same reason and at the same cost:
        // one KV write a tick. An unflushed counter reports nothing, and a
        // traffic report that is always empty is worse than none, because it
        // reads as "no traffic" rather than as "not wired up".
        if (typeof flushTraffic === 'function') {
          await flushTraffic().catch(err => console.error('[Cron] traffic flush failed:', err && err.message || err));
        }

        if (typeof checkAlerts === 'function') {
          await checkAlerts().catch(err => console.error('[Cron] checkAlerts failed:', err && err.message || err));
        }
        if (typeof processScanLeadDrip === 'function') {
          await processScanLeadDrip().catch(err => console.error('[Cron] drip failed:', err && err.message || err));
        }
      } catch (err) {
        console.error('Worker scheduled crashed:', err && err.stack || err);
      }
    })());
  },
};
