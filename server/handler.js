// handler.js — lalla filter compositor core (single-photo burn + photobooth strip).
// Runtime : Node >= 18 + sharp (see package.json / server/package.json)
// Used by : server/server.js (local/LAN HTTP server), api/index.js (Vercel),
//           Dockerfile (always-on container, PORT 7860 for HF Spaces).
//
// Routes
//   GET  /health                     -> "ok"
//   GET  /                           -> service info (JSON)
//   GET  /assets/filters/<file>      -> frame png/webp served from ../assets/filters
//   GET  /r/<id>.jpg                 -> composed JPEG kept in RAM 15 min (public-host mode)
//   POST /generateFilteredImage      -> signed; burn one frame or compose a
//                                       photobooth strip, returns Locket-shaped JSON
//   POST /applyFilter                -> alias of /generateFilteredImage
//
// Signature (same code as locket-filter.js):
//   ts  = unix seconds (header X-Lalla-Filter-Ts)
//   len = UTF-8 byte length of the POST body
//   sig = fnv1a32(key+":"+ts+":"+len) + fnv1a32(ts+":"+key+":"+salt+":"+len)  (X-Lalla-Filter-Sig)
//
// Photobooth sessions
//   stateless : body carries `lalla_photos` (array of photo URLs already taken in
//               the current strip, max = slots; current photoURL is appended if
//               missing). Fetch all in parallel, old dead URLs are dropped, the
//               current photo failing is an error. Works on serverless hosts
//               (Vercel) because the client (locket-filter.js persistentStore)
//               owns the session. Response adds `stateless:true`,
//               `lalla_photos:[kept urls]`.
//   RAM       : no `lalla_photos` in the body -> in-memory session keyed by
//               uid+filter (old behaviour, best on a long-running host).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns');
const sharp = require('sharp');
const geo = require('./geo.js');

// Prefer IPv4 for outbound photo fetches: Firebase Storage publishes AAAA too,
// and a broken IPv6 path on the LAN host costs 1-3s per fetch waiting for the
// Happy Eyeballs fallback — enough to blow the Stash script timeout.
try { dns.setDefaultResultOrder('ipv4first'); } catch (e) { /* older runtime */ }

const CFG = require('./config.json');
const CATALOG = require('../src/catalog.json');
const GEO = require('../src/geo.json');
const ROOT = path.resolve(__dirname, '..');
const FILTER_DIR = path.join(ROOT, 'assets', 'filters');

const BURN_SIZE = Number(CFG.burnSize) || 1600;
const JPEG_Q = Number(CFG.jpegQuality) || 95;
const MAX_BODY = 8 * 1024 * 1024;
const MAX_LIST_PHOTOS = 8;
const JSON_CT = 'application/json; charset=utf-8';
const BUCKET = 1200; // normalized geometry space (see geo.js)

// ------------------------------------------------------------------ catalog
const FILTERS = new Map();
let HD_FRAMES = 0;
for (const rec of CATALOG.f) {
  const id = rec[0];
  const ov = (GEO.overrides && GEO.overrides[id]) || null;
  const slots = ov && ov.slots ? ov.slots : rec[8];
  const layout = ov && ov.layout ? ov.layout : CATALOG.lays[rec[9]];
  const g = GEO.rects && GEO.rects[id];
  const file = String(rec[6] || '').split('?')[0];
  if (/\.webp$/i.test(file)) HD_FRAMES++;
  FILTERS.set(id, {
    id,
    title: rec[1] || id,
    colors: [rec[3] || '#FDE68A', rec[4] || '#FBCFE8', rec[5] || '#BFDBFE'],
    file,
    slots,
    layout,
    rects: g ? g.map(a => ({ x: a[0], y: a[1], w: a[2], h: a[3] })) : null,
  });
}

// ------------------------------------------------------------------- helpers
function fnv1a32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x1000193);
  }
  return ('00000000' + (h >>> 0).toString(16)).slice(-8);
}
function expectedSig(ts, len) {
  return fnv1a32(CFG.key + ':' + ts + ':' + len) +
         fnv1a32(ts + ':' + CFG.key + ':' + CFG.salt + ':' + len);
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function headerValue(headers, name) {
  if (!headers) return '';
  if (headers[name] !== undefined) return String(headers[name]);
  const lower = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) return String(headers[k]);
  }
  return '';
}

function send(res, status, contentType, body, extraHeaders) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  const headers = Object.assign({
    'Content-Type': contentType,
    'Content-Length': buf.length,
  }, extraHeaders || {});
  res.writeHead(status, headers);
  res.end(buf);
}
function sendJson(res, status, obj) {
  send(res, status, JSON_CT, JSON.stringify(obj), { 'Cache-Control': 'no-store' });
}

// Accepts every body shape a host may hand us:
//   raw stream (http.createServer), Buffer, string, or an already-parsed value
//   (Vercel Node runtime sets req.body to the parsed JSON object). The client
//   signs JSON.stringify(root) of the body it sends, so re-stringifying the
//   parsed object here yields byte-identical JSON.
function readBody(req, maxBytes) {
  if (req.body !== undefined && req.body !== null) {
    let buf;
    if (Buffer.isBuffer(req.body)) buf = req.body;
    else if (typeof req.body === 'string') buf = Buffer.from(req.body, 'utf8');
    else buf = Buffer.from(JSON.stringify(req.body), 'utf8');
    if (buf.length > maxBytes) {
      return Promise.reject(Object.assign(new Error('body too large'), { code: 'TOO_LARGE' }));
    }
    return Promise.resolve(buf);
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += b.length;
      if (total > maxBytes) {
        done = true;
        reject(Object.assign(new Error('body too large'), { code: 'TOO_LARGE' }));
        if (typeof req.destroy === 'function') req.destroy();
        return;
      }
      chunks.push(b);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

// ------------------------------------------------------- request extraction
// Mirrors the reference ExtractPhotoURLAndFilterID + ExtractUIDHint.
const PHOTO_KEYS = ['imageUrl', 'image_url', 'inputUrl', 'input_url', 'downloadUrl', 'download_url', 'photoUrl', 'photo_url', 'url'];
const FILTER_KEYS = ['filterId', 'filter_id', 'filterUid', 'filter_uid', 'filter', 'id'];
const UID_KEYS = ['original_app_user_id', 'userId', 'user_id', 'uid'];
const LIST_KEYS = ['lalla_photos', 'lallaPhotos'];
const PHOTO_RE = /https?:\/\/[^\s"'<>\\)]+\.(?:jpg|jpeg|png|webp|heic)[^\s"'<>\\)]*/i;
const UID_RE = /"(?:original_app_user_id|user_id|userid|uid)"\s*:\s*"([^"]{4,64})"/i;

function pickString(scope, keys) {
  for (const k of keys) {
    const v = scope[k];
    if (typeof v === 'string' && v) return v;
  }
  return '';
}
function pickUrlList(scope, keys) {
  for (const k of keys) {
    const v = scope[k];
    if (!Array.isArray(v)) continue;
    const out = [];
    for (const item of v) {
      if (typeof item !== 'string') continue;
      const u = item.trim();
      if (!/^https?:\/\//i.test(u)) continue;
      if (out.includes(u)) continue;
      out.push(u);
      if (out.length >= MAX_LIST_PHOTOS) break;
    }
    if (out.length) return out;
  }
  return [];
}
// The iOS app posts ~1.5 MB to generateFilteredImage. Some builds inline the
// photo as base64 inside the JSON; when that exists we use it directly instead
// of a second download from Firebase Storage (the 2-3s part of a request).
function decodeInlineImage(s) {
  if (typeof s !== 'string' || s.length < 4096) return null;
  let b64 = s;
  const m = /^data:image\/(?:jpeg|jpg|png|webp);base64,/i.exec(s);
  if (m) b64 = s.slice(m[0].length);
  else if (!/^[A-Za-z0-9+/=\r\n]+$/.test(s.slice(0, 256)) || !/^[A-Za-z0-9+/=\r\n]+$/.test(s.slice(-256))) return null;
  if (b64.length > 40000000) return null;
  let buf;
  try { buf = Buffer.from(b64, 'base64'); } catch (e) { return null; }
  if (buf.length < 2048) return null;
  const jpeg = buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
  const png = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47;
  const webp = buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP';
  return (jpeg || png || webp) ? buf : null;
}
function findInlineImage(root) {
  let best = null;
  const stack = [root];
  let steps = 0;
  while (stack.length && steps < 2000) {
    const cur = stack.pop();
    steps++;
    if (typeof cur === 'string') {
      if (cur.length >= 4096) {
        const b = decodeInlineImage(cur);
        if (b && (!best || b.length > best.length)) best = b;
      }
      continue;
    }
    if (!cur || typeof cur !== 'object') continue;
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length && i < 64; i++) stack.push(cur[i]);
    } else {
      for (const k of Object.keys(cur)) stack.push(cur[k]);
    }
  }
  return best;
}

function extractRequest(bodyStr) {
  let photoURL = '', filterID = '', uidHint = '', lallaPhotos = [], inlinePhoto = null;
  try {
    const root = JSON.parse(bodyStr);
    if (root && typeof root === 'object') {
      const scopes = [root];
      if (root.data && typeof root.data === 'object') scopes.push(root.data);
      if (root.request && typeof root.request === 'object') scopes.push(root.request);
      if (root.params && typeof root.params === 'object') scopes.push(root.params);
      for (const scope of scopes) {
        if (!photoURL) photoURL = pickString(scope, PHOTO_KEYS);
        if (!filterID) filterID = pickString(scope, FILTER_KEYS);
        if (!uidHint) uidHint = pickString(scope, UID_KEYS);
        if (!lallaPhotos.length) lallaPhotos = pickUrlList(scope, LIST_KEYS);
        if (photoURL && filterID && uidHint && lallaPhotos.length) break;
      }
      inlinePhoto = findInlineImage(root);
    }
  } catch (e) { /* regex fallback below */ }
  if (!photoURL) {
    const m = bodyStr.match(PHOTO_RE);
    if (m) photoURL = m[0].replace(/\\u0026/g, '&').replace(/\\/g, '');
  }
  if (!uidHint) {
    const m = bodyStr.match(UID_RE);
    if (m) uidHint = m[1];
  }
  return { photoURL: photoURL.trim(), filterID: filterID.trim(), uidHint: uidHint.trim(), lallaPhotos, inlinePhoto };
}

// Body shape for diagnostics: key path -> string length (never the value).
function bodyShape(bodyStr) {
  try {
    const root = JSON.parse(bodyStr);
    const out = [];
    const walk = (o, prefix, depth) => {
      if (!o || typeof o !== 'object' || depth > 2) return;
      for (const k of Object.keys(o)) {
        const v = o[k];
        const p = prefix ? prefix + '.' + k : k;
        if (typeof v === 'string') out.push(p + ':' + v.length);
        else if (v && typeof v === 'object') walk(v, p, depth + 1);
        else out.push(p + ':' + typeof v);
      }
    };
    walk(root, '', 0);
    return out.slice(0, 40).join(',');
  } catch (e) { return 'raw-string'; }
}

// ---------------------------------------------------------------- networking
// Firebase Storage URLs from the app carry an explicit :443/ that some CDNs
// treat as a distinct cache key; strip default ports so the fetch hits the
// same edge the phone already warmed up.
function normalizePhotoUrl(u) {
  return String(u || '').trim().replace(/^(https?:\/\/[^\/]+?):(?:80|443)(\/)/i, '$1$2');
}

// Photo cache: a photobooth strip re-fetches the same session URLs on every
// step. Keep decoded bytes in RAM briefly so step 4 only fetches photo 4.
const photoCache = new Map(); // normalized url -> { buf, at }
const PHOTO_TTL_MS = 10 * 60 * 1000;
const PHOTO_MAX = 48;
const PHOTO_CACHE_BYTES = 64 * 1024 * 1024;
let photoCacheBytes = 0;
function photoCacheDrop(url) {
  const rec = photoCache.get(url);
  if (!rec) return;
  photoCacheBytes -= rec.buf.length;
  photoCache.delete(url);
}
function photoCacheGet(url) {
  const rec = photoCache.get(url);
  if (!rec) return null;
  if (Date.now() - rec.at > PHOTO_TTL_MS) { photoCacheDrop(url); return null; }
  photoCache.delete(url);
  photoCache.set(url, rec);
  return rec.buf;
}
function photoCacheSet(url, buf) {
  if (!url || !buf || buf.length === 0 || buf.length > 8 * 1024 * 1024) return;
  photoCacheDrop(url);
  photoCache.set(url, { buf, at: Date.now() });
  photoCacheBytes += buf.length;
  while (photoCache.size > PHOTO_MAX || photoCacheBytes > PHOTO_CACHE_BYTES) {
    const oldest = photoCache.keys().next().value;
    if (oldest === undefined) break;
    photoCacheDrop(oldest);
  }
}
// Inline photo from the app body wins over a network fetch; otherwise cache or fetch.
async function getPhoto(url, inlineBuf) {
  const key = normalizePhotoUrl(url);
  if (inlineBuf && inlineBuf.length) {
    photoCacheSet(key, inlineBuf);
    return inlineBuf;
  }
  const hit = photoCacheGet(key);
  if (hit) return hit;
  const buf = await fetchPhoto(key || url);
  photoCacheSet(key, buf);
  return buf;
}

async function fetchPhoto(url) {
  const target = normalizePhotoUrl(url);
  const t0 = Date.now();
  let lastErr = null;
  let backoff = 300;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, backoff));
    backoff *= 3;
    try {
      const resp = await fetch(target, {
        redirect: 'follow',
        headers: { 'User-Agent': 'Locket/3938', 'Accept': 'image/*,*/*' },
        signal: AbortSignal.timeout(20000),
      });
      if (resp.status === 429 || resp.status >= 500) {
        lastErr = new Error('photo fetch ' + resp.status);
        try { await resp.arrayBuffer(); } catch (e) { /* drain */ }
        continue;
      }
      if (!resp.ok) { lastErr = new Error('photo fetch ' + resp.status); break; }
      const ab = await resp.arrayBuffer();
      const buf = Buffer.from(ab);
      if (buf.length === 0) { lastErr = new Error('photo empty'); continue; }
      if (buf.length > (CFG.maxPhotoBytes || 26214400)) throw new Error('photo too large');
      const ms = Date.now() - t0;
      if (ms > 800) console.log('[' + new Date().toISOString() + '] fetchPhoto slow ms=' + ms + ' bytes=' + buf.length + ' attempt=' + (attempt + 1) + ' url=' + target.slice(0, 140));
      return buf;
    } catch (e) {
      lastErr = e;
      if (/too large/i.test(String(e && e.message))) break;
    }
  }
  throw lastErr || new Error('photo fetch failed');
}

// --------------------------------------------------------------- frame cache
const frameCache = new Map(); // `${id}@${size}` -> Buffer PNG (alpha) resized to size
async function framePng(entry, size) {
  const key = entry.id + '@' + size;
  const hit = frameCache.get(key);
  if (hit) { frameCache.delete(key); frameCache.set(key, hit); return hit; }
  if (!/^[A-Za-z0-9_.\-]+\.(png|webp)$/i.test(entry.file)) throw new Error('bad frame file');
  const file = path.join(FILTER_DIR, entry.file);
  const buf = await sharp(file).resize(size, size, { fit: 'fill' }).png().toBuffer();
  frameCache.set(key, buf);
  while (frameCache.size > 32) frameCache.delete(frameCache.keys().next().value);
  return buf;
}

// ------------------------------------------------------------ result store
// Hosted output mode: when a POST arrives through a public host (Cloudflare
// tunnel, Vercel, VPS domain) the Locket JSON carries
// https://<host>/r/<id>.jpg instead of a data: URL — the app expects an HTTPS
// URL it can fetch. The JPEG lives in RAM for 15 minutes (cap 80). Private
// hosts (LAN IP, localhost) keep the inline data: URL.
const RESULT_TTL_MS = 15 * 60 * 1000;
const RESULT_MAX = 80;
const resultStore = new Map(); // id -> { buf, created }
function storeResultJpeg(buf) {
  const now = Date.now();
  for (const [k, v] of resultStore) {
    if (now - v.created > RESULT_TTL_MS) resultStore.delete(k);
  }
  while (resultStore.size >= RESULT_MAX) resultStore.delete(resultStore.keys().next().value);
  const id = crypto.randomBytes(16).toString('hex');
  resultStore.set(id, { buf, created: now });
  return id;
}
function isPrivateHostHeader(hostHeader) {
  const host = String(hostHeader || '').trim().toLowerCase();
  if (!host) return true;
  let h = host;
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    h = end === -1 ? h.slice(1) : h.slice(1, end);
  } else {
    h = h.split(':')[0];
  }
  if (!h) return true;
  if (h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  if (/\.(localhost|local|lan|internal|home|arpa)$/.test(h)) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  return false;
}
function requestBase(req) {
  const headers = (req && req.headers) || {};
  let host = headerValue(headers, 'x-forwarded-host').split(',')[0].trim();
  if (!host) host = headerValue(headers, 'host').trim();
  if (!host || isPrivateHostHeader(host)) return '';
  let proto = headerValue(headers, 'x-forwarded-proto').split(',')[0].trim().toLowerCase();
  if (proto !== 'https' && proto !== 'http') {
    if (req && req.socket && req.socket.encrypted) proto = 'https';
    else {
      const bareHost = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0];
      const ipLiteral = /^\d+\.\d+\.\d+\.\d+$/.test(bareHost) || bareHost.indexOf(':') !== -1;
      proto = ipLiteral ? 'http' : 'https';
    }
  }
  return proto + '://' + host;
}
// Swap a composed data: URL for a hosted /r/<id>.jpg URL on every field the
// app (or community scripts) may read.
function hostedResult(out, base) {
  if (!base || !out || !out.result) return out;
  const first = out.result.outputUrl || (out.result.data && out.result.data.output_url);
  if (typeof first !== 'string' || first.indexOf('data:image/') !== 0) return out;
  const comma = first.indexOf(',');
  if (comma === -1 || first.slice(0, comma).indexOf('base64') === -1) return out;
  let buf;
  try { buf = Buffer.from(first.slice(comma + 1), 'base64'); } catch (e) { return out; }
  if (!buf.length) return out;
  const id = storeResultJpeg(buf);
  const hosted = base + '/r/' + id + '.jpg';
  const fields = { output: hosted, outputUrl: hosted, output_url: hosted, url: hosted, imageUrl: hosted, image_url: hosted, status: 200 };
  out.result = Object.assign({}, out.result, fields, { data: Object.assign({}, out.result.data || {}, fields) });
  out.data = Object.assign({}, out.data || {}, fields);
  out.output = hosted;
  out.outputUrl = hosted;
  out.output_url = hosted;
  return out;
}

// ------------------------------------------------------------- locket JSON
// Compact shape: the dataURL appears exactly 3 times (result.outputUrl,
// result.data.output_url — the field the Locket app reads — and data.output_url).
// The old 20-copy body was ~14 MB for a real 512 KB JPEG and blew Vercel's
// 4.5 MB response limit; 3 copies stay under ~2.1 MB for the same photo.
function locketJSON(dataURL, width, height, frame) {
  const data = { output_url: dataURL, status: 200 };
  const result = {
    outputUrl: dataURL,
    status: 200,
    is_locked: false, is_gold: true, is_premium: true,
    requires_gold: false, requires_subscription: false,
    is_subscribed: true, unlocked: true,
    data: { output_url: dataURL, status: 200 },
  };
  return {
    ok: true, frame: frame || 'burned', width, height,
    result, data,
  };
}
function mockJSON(photoURL) {
  return locketJSON(photoURL, 0, 0, 'mock');
}

// --------------------------------------------------------------- burn single
async function burnSingle(entry, inlineBuf) {
  const size = BURN_SIZE;
  const photoBuf = await getPhoto(entry.photoURL, inlineBuf);
  const meta = await sharp(photoBuf).metadata();
  if (!meta.width || !meta.height) throw new Error('photo decode failed');
  const frame = await framePng(entry, size);
  const jpeg = await sharp(photoBuf)
    .rotate()
    .resize(size, size, { fit: 'cover', position: sharp.strategy.attention })
    .composite([{ input: frame, blend: 'over' }])
    .jpeg({ quality: JPEG_Q, chromaSubsampling: '4:4:4' })
    .toBuffer();
  return locketJSON('data:image/jpeg;base64,' + jpeg.toString('base64'), size, size, 'burned');
}

// ----------------------------------------------------------------- strip
const stripSessions = new Map(); // key -> { photos: Buffer[], urls: string[], updated: number }
const STRIP_TTL_MS = (Number(CFG.sessionTtlMin) || 60) * 60 * 1000;
const STRIP_MAX = Number(CFG.maxSessions) || 200;

const STRIP_UID_RE = /(?:^|\/|%2f|%2F)users(?:\/|%2f|%2F)([A-Za-z0-9_-]{8,})/;
const STRIP_UID_CLEAN = /^[A-Za-z0-9_-]{4,64}$/;

function stripSessionKey(photoURL, auth, filterID, uidHint) {
  const id = String(filterID || '').toLowerCase();
  if (uidHint && STRIP_UID_CLEAN.test(uidHint)) return 'u:' + uidHint + '|' + id;
  const m = String(photoURL || '').match(STRIP_UID_RE);
  if (m) return 'u:' + m[1] + '|' + id;
  const a = String(auth || '').trim();
  if (a) return 'a:' + crypto.createHash('sha256').update(a).digest('hex').slice(0, 16) + '|' + id;
  return '';
}

function pruneSessions(now) {
  for (const [k, s] of stripSessions) {
    if (now - s.updated > STRIP_TTL_MS) stripSessions.delete(k);
  }
  while (stripSessions.size > STRIP_MAX) {
    let oldestKey = '', oldest = Infinity;
    for (const [k, s] of stripSessions) if (s.updated < oldest) { oldest = s.updated; oldestKey = k; }
    if (!oldestKey) break;
    stripSessions.delete(oldestKey);
  }
}

function addToStripSession(key, photoURL, jpeg, slots) {
  const now = Date.now();
  pruneSessions(now);
  let sess = stripSessions.get(key);
  if (!sess) { sess = { photos: [], urls: [], updated: now }; stripSessions.set(key, sess); }
  if (!sess.urls.includes(photoURL)) {
    sess.photos.push(jpeg);
    sess.urls.push(photoURL);
    sess.updated = now;
  }
  if (slots > 0 && sess.photos.length > slots) {
    sess.photos = [jpeg];
    sess.urls = [photoURL];
    sess.updated = now;
  }
  const snapshot = sess.photos.slice();
  const urls = sess.urls.slice();
  const complete = slots > 0 && snapshot.length >= slots;
  if (complete) stripSessions.delete(key);
  return { snapshot, urls, complete };
}

// Shrink the captured photo for session storage (target <= 680 KB).
const STRIP_PROFILES = [[1800, 93], [1400, 92], [1150, 90], [950, 88], [800, 85]];
async function stripThumb(photoBuf) {
  let out = null;
  for (const [side, quality] of STRIP_PROFILES) {
    out = await sharp(photoBuf).rotate()
      .resize(side, side, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality }).toBuffer();
    if (out.length <= 680000) break;
  }
  return out;
}

const guideCache = new Map();
function svgGuide(w, h, entry, index, total) {
  const c1 = entry.colors[1], c2 = entry.colors[2];
  const label = geo.guideLabel(index, total) || (index + 1) + '/' + total;
  const main = 'Ảnh ' + (index + 1) + '/' + total;
  const fs1 = Math.max(18, Math.round(Math.min(w, h) * 0.13));
  const fs2 = Math.max(12, Math.round(Math.min(w, h) * 0.085));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/>
  </linearGradient></defs>
  <rect width="${w}" height="${h}" fill="url(#g)"/>
  <rect x="${Math.round(w * 0.04)}" y="${Math.round(h * 0.04)}" width="${Math.round(w * 0.92)}" height="${Math.round(h * 0.92)}"
        rx="${Math.round(Math.min(w, h) * 0.06)}" fill="none" stroke="#ffffff" stroke-opacity="0.85" stroke-width="${Math.max(2, Math.round(Math.min(w, h) * 0.012))}" stroke-dasharray="${Math.round(Math.min(w, h) * 0.05)} ${Math.round(Math.min(w, h) * 0.035)}"/>
  <text x="50%" y="${Math.round(h * 0.47)}" text-anchor="middle" dominant-baseline="middle"
        font-family="Helvetica, Arial, sans-serif" font-size="${fs1}" font-weight="700" fill="#ffffff" fill-opacity="0.96">${main}</text>
  <text x="50%" y="${Math.round(h * 0.62)}" text-anchor="middle" dominant-baseline="middle"
        font-family="Helvetica, Arial, sans-serif" font-size="${fs2}" font-weight="500" fill="#ffffff" fill-opacity="0.85">${label}</text>
</svg>`;
  return Buffer.from(svg, 'utf8');
}
async function guidePng(w, h, entry, index, total) {
  const key = entry.id + '|' + w + 'x' + h + '|' + index + '/' + total;
  const hit = guideCache.get(key);
  if (hit) return hit;
  const png = await sharp(svgGuide(w, h, entry, index, total)).png().toBuffer();
  guideCache.set(key, png);
  while (guideCache.size > 96) guideCache.delete(guideCache.keys().next().value);
  return png;
}

function rectPx(r, cw, ch) {
  const x = Math.max(0, Math.round(r.x * cw / BUCKET));
  const y = Math.max(0, Math.round(r.y * ch / BUCKET));
  const x1 = Math.min(cw, Math.round((r.x + r.w) * cw / BUCKET));
  const y1 = Math.min(ch, Math.round((r.y + r.h) * ch / BUCKET));
  return { x, y, w: Math.max(1, x1 - x), h: Math.max(1, y1 - y) };
}

async function composeStrip(photos, entry, rects) {
  const cw = BURN_SIZE, ch = BURN_SIZE;
  const layers = [];
  const total = rects.length;
  for (let i = 0; i < total; i++) {
    const dst = rectPx(rects[i], cw, ch);
    if (i < photos.length) {
      // 3% bleed so a few pixels of geo drift never leave a white seam.
      const padX = Math.max(1, Math.floor(dst.w * 3 / 100));
      const padY = Math.max(1, Math.floor(dst.h * 3 / 100));
      const bx = Math.max(0, dst.x - padX), by = Math.max(0, dst.y - padY);
      const bw = Math.min(cw, dst.x + dst.w + padX) - bx;
      const bh = Math.min(ch, dst.y + dst.h + padY) - by;
      const img = await sharp(photos[i]).resize(bw, bh, { fit: 'cover', position: sharp.strategy.attention })
        .jpeg({ quality: 95 }).toBuffer();
      layers.push({ input: img, left: bx, top: by });
    } else {
      const g = await guidePng(dst.w, dst.h, entry, i, total);
      layers.push({ input: g, left: dst.x, top: dst.y });
    }
  }
  const frame = await framePng(entry, cw);
  layers.push({ input: frame, left: 0, top: 0 });
  const jpeg = await sharp({ create: { width: cw, height: ch, channels: 3, background: '#ffffff' } })
    .composite(layers)
    .jpeg({ quality: JPEG_Q, chromaSubsampling: '4:4:4' })
    .toBuffer();
  return jpeg;
}

// Stateless strip: the client carries the URL list (persistentStore), so any
// instance can rebuild the strip after a cold start or on another region.
async function composeStateless(photoURL, list, entry, rects, inlineBuf) {
  const slots = rects.length;
  const urls = [];
  for (const raw of list) {
    const u = String(raw || '').trim();
    if (!/^https?:\/\//i.test(u)) continue;
    if (!urls.includes(u)) urls.push(u);
  }
  if (!urls.includes(photoURL)) urls.push(photoURL);
  const kept = urls.slice(-slots);
  const results = await Promise.allSettled(kept.map(u => getPhoto(u, u === photoURL ? inlineBuf : null)));
  const buffers = [];
  const usedUrls = [];
  for (let i = 0; i < kept.length; i++) {
    const r = results[i];
    if (r.status === 'fulfilled') { buffers.push(r.value); usedUrls.push(kept[i]); continue; }
    if (kept[i] === photoURL) throw (r.reason || new Error('photo fetch failed'));
    // an older photo URL died (expired CDN link) -> drop it, keep the strip alive
  }
  if (!buffers.length) throw new Error('no photos in strip');
  const thumbs = await Promise.all(buffers.map(b => stripThumb(b)));
  const jpeg = await composeStrip(thumbs, entry, rects);
  const out = locketJSON('data:image/jpeg;base64,' + jpeg.toString('base64'), BURN_SIZE, BURN_SIZE, 'strip');
  out.photos = thumbs.length;
  out.slots = slots;
  out.complete = thumbs.length >= slots;
  out.stateless = true;
  out.lalla_photos = usedUrls;
  return out;
}

async function handleFilter(photoURL, filterID, uidHint, auth, lallaPhotos, inlineBuf) {
  const entry = FILTERS.get(filterID);
  if (!entry) return mockJSON(photoURL);
  const eff = Object.assign({}, entry, { photoURL });

  if (entry.slots <= 1) {
    return burnSingle(eff, inlineBuf);
  }

  const rects = geo.sanitizeRects(entry.rects || geo.fallbackRects(entry.layout, entry.slots), entry.slots);
  if (Array.isArray(lallaPhotos) && lallaPhotos.length) {
    return composeStateless(photoURL, lallaPhotos, eff, rects, inlineBuf);
  }

  const key = stripSessionKey(photoURL, auth, filterID, uidHint);
  if (!key) return burnSingle(eff, inlineBuf);

  const photoBuf = await getPhoto(photoURL, inlineBuf);
  const thumb = await stripThumb(photoBuf);
  const { snapshot, urls, complete } = addToStripSession(key, photoURL, thumb, rects.length);
  const jpeg = await composeStrip(snapshot, eff, rects);
  const out = locketJSON('data:image/jpeg;base64,' + jpeg.toString('base64'), BURN_SIZE, BURN_SIZE, 'strip');
  out.photos = snapshot.length;
  out.slots = rects.length;
  out.complete = complete;
  out.lalla_photos = urls;
  return out;
}

// ------------------------------------------------------------------ routing
async function handleFilterPost(req, res) {
  let body;
  try { body = await readBody(req, MAX_BODY); }
  catch (e) {
    const status = e.code === 'TOO_LARGE' ? 413 : 400;
    return sendJson(res, status, { ok: false, error: { message: e.message, status: 'BAD_REQUEST' } });
  }
  const ts = headerValue(req.headers, 'x-lalla-filter-ts');
  const sig = headerValue(req.headers, 'x-lalla-filter-sig');
  if (!ts || !sig) return sendJson(res, 403, { ok: false, error: { message: 'missing signature headers', status: 'FORBIDDEN' } });
  const tsNum = Number(ts);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > (Number(CFG.maxSkewSec) || 300)) {
    return sendJson(res, 403, { ok: false, error: { message: 'stale timestamp', status: 'FORBIDDEN' } });
  }
  const bodyStr = body.toString('utf8');
  const len = Buffer.byteLength(bodyStr, 'utf8');
  if (!safeEqual(expectedSig(String(ts), String(len)), String(sig))) {
    console.warn('[bad sig]', (req.socket && req.socket.remoteAddress) || headerValue(req.headers, 'x-forwarded-for'), 'ts=' + ts, 'len=' + len);
    return sendJson(res, 403, { ok: false, error: { message: 'bad signature', status: 'FORBIDDEN' } });
  }

  const t0 = Date.now();
  const ex = extractRequest(bodyStr);
  const shape = bodyShape(bodyStr);
  if (!/^https?:\/\//i.test(ex.photoURL)) {
    return sendJson(res, 400, { ok: false, error: { message: 'photoURL missing', status: 'BAD_REQUEST' } });
  }
  try {
    const auth = headerValue(req.headers, 'authorization');
    const out = await handleFilter(ex.photoURL, ex.filterID, ex.uidHint, auth, ex.lallaPhotos, ex.inlinePhoto);
    // Public host (tunnel / Vercel / domain) -> hosted https URL; LAN/localhost
    // -> inline data URL. LALLA_URL_MODE=data forces inline even on public hosts.
    const base = process.env.LALLA_URL_MODE === 'data' ? '' : requestBase(req);
    hostedResult(out, base);
    // Vercel caps function responses at 4.5 MB. A 3-copy body with a 1 MB
    // JPEG sits at ~3.9 MB; if a very busy frame pushes it over the soft
    // limit, drop the redundant data.output_url copy (the app reads
    // result.data.output_url) instead of losing the image.
    const limit = Number(process.env.LALLA_RESPONSE_LIMIT) || 4300000;
    let payload = JSON.stringify(out);
    let copies = (payload.match(/data:image\/jpeg;base64,/g) || []).length;
    if (payload.length > limit && out.data && out.data.output_url !== undefined) {
      delete out.data.output_url;
      payload = JSON.stringify(out);
      copies = (payload.match(/data:image\/jpeg;base64,/g) || []).length;
    }
    send(res, 200, JSON_CT, payload, { 'Cache-Control': 'no-store' });
    console.log('[' + new Date().toISOString() + '] filter id=' + ex.filterID + ' frame=' + out.frame +
      (out.slots ? ' photos=' + out.photos + '/' + out.slots + (out.complete ? ' complete' : '') : '') +
      (out.stateless ? ' stateless' : '') +
      (base ? ' hosted=' + base : '') +
      ' bytes=' + payload.length + ' copies=' + copies +
      ' inline=' + (ex.inlinePhoto ? ex.inlinePhoto.length : 0) +
      ' shape=' + shape + ' ms=' + (Date.now() - t0));
  } catch (e) {
    console.error('[' + new Date().toISOString() + '] filter id=' + ex.filterID + ' ERROR ' + (e && e.message) +
      ' inline=' + (ex.inlinePhoto ? ex.inlinePhoto.length : 0) + ' shape=' + shape + ' ms=' + (Date.now() - t0));
    sendJson(res, 502, { ok: false, error: { message: 'compositor error: ' + (e && e.message), status: 'UPSTREAM_UNAVAILABLE' } });
  }
}

function serveAsset(req, res, pathname) {
  const name = pathname.slice('/assets/filters/'.length);
  if (!/^[A-Za-z0-9_.\-]+\.(png|jpg|jpeg|webp)$/i.test(name) || name.indexOf('..') !== -1) {
    return send(res, 400, 'text/plain', 'bad name');
  }
  const file = path.join(FILTER_DIR, name);
  if (path.dirname(file) !== FILTER_DIR) return send(res, 400, 'text/plain', 'bad name');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'text/plain', 'not found');
    const ext = path.extname(name).toLowerCase();
    const ct = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    res.writeHead(200, {
      'Content-Type': ct, 'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=86400', 'Access-Control-Allow-Origin': '*',
    });
    res.end(buf);
  });
}

function serveResult(req, res, pathname) {
  const m = /^\/r\/([a-f0-9]{32})\.jpg$/.exec(pathname);
  if (!m) return send(res, 404, 'text/plain', 'not found');
  const rec = resultStore.get(m[1]);
  const ua = headerValue(req.headers, 'user-agent').slice(0, 48);
  if (!rec || Date.now() - rec.created > RESULT_TTL_MS) {
    if (rec) resultStore.delete(m[1]);
    console.log('[' + new Date().toISOString() + '] GET /r/ 404 id=' + m[1].slice(0, 8) + ' ua=' + ua);
    return send(res, 404, 'text/plain', 'not found');
  }
  console.log('[' + new Date().toISOString() + '] GET /r/ 200 id=' + m[1].slice(0, 8) + ' bytes=' + rec.buf.length + ' ua=' + ua);
  res.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Content-Length': rec.buf.length,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(rec.buf);
}

// Universal entry: node http server (server/server.js) and Vercel (api/index.js).
async function handle(req, res) {
  let url;
  try { url = new URL(req.url || '/', 'http://localhost'); } catch (e) { return send(res, 400, 'text/plain', 'bad request'); }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch (e) { return send(res, 400, 'text/plain', 'bad request'); }

  if (req.method === 'GET' && pathname === '/health') return send(res, 200, 'text/plain', 'ok');
  if (req.method === 'GET' && pathname === '/') {
    return sendJson(res, 200, {
      ok: true, service: 'lalla-filter-server', version: '6.3.0',
      filters: FILTERS.size,
      multiSlot: FILTERS.size ? [...FILTERS.values()].filter(f => f.slots > 1).length : 0,
      hdFrames: HD_FRAMES,
      burnSize: BURN_SIZE,
      routes: ['/health', '/assets/filters/<file>', '/r/<id>.jpg', 'POST /generateFilteredImage', 'POST /applyFilter'],
    });
  }
  if (req.method === 'GET' && pathname.startsWith('/assets/filters/')) return serveAsset(req, res, pathname);
  if (req.method === 'GET' && pathname.startsWith('/r/')) return serveResult(req, res, pathname);
  if (req.method === 'POST' && (pathname === '/generateFilteredImage' || pathname === '/applyFilter')) {
    return handleFilterPost(req, res);
  }
  sendJson(res, 404, { ok: false, error: { message: 'not found', status: 'NOT_FOUND' } });
}

module.exports = { handle, handleFilter, FILTERS, locketJSON, extractRequest, readBody, framePng };
