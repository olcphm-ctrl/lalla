// server.js — lalla filter compositor (single-photo burn + photobooth strip).
// Runtime : Node >= 18 + sharp (see package.json)
// Start   : cd server && npm install && node server.js
//
// Routes
//   GET  /health                     -> "ok"
//   GET  /                           -> service info (JSON)
//   GET  /assets/filters/<file>.png  -> frame PNG served from ../assets/filters
//   POST /generateFilteredImage      -> signed; burn one frame or accumulate a
//                                       photobooth strip session, returns Locket-shaped JSON
//   POST /applyFilter                -> alias of /generateFilteredImage
//
// Signature (same code as locket-filter.js):
//   ts  = unix seconds (header X-Lalla-Filter-Ts)
//   len = UTF-8 byte length of the POST body
//   sig = fnv1a32(key+":"+ts+":"+len) + fnv1a32(ts+":"+key+":"+salt+":"+len)  (X-Lalla-Filter-Sig)
'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const geo = require('./geo.js');

const ROOT = path.resolve(__dirname, '..');
const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'catalog.json'), 'utf8'));
const GEO = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'geo.json'), 'utf8'));
const FILTER_DIR = path.join(ROOT, 'assets', 'filters');

const PORT = Number(process.env.PORT || CFG.port || 8787);
const HOST = process.env.HOST || CFG.host || '0.0.0.0';
const BURN_SIZE = Number(CFG.burnSize) || 1600;
const JPEG_Q = Number(CFG.jpegQuality) || 95;
const MAX_BODY = 2 * 1024 * 1024;
const JSON_CT = 'application/json; charset=utf-8';
const BUCKET = 1200; // normalized geometry space (see geo.js)

// ------------------------------------------------------------------ catalog
const FILTERS = new Map();
for (const rec of CATALOG.f) {
  const id = rec[0];
  const ov = (GEO.overrides && GEO.overrides[id]) || null;
  const slots = ov && ov.slots ? ov.slots : rec[8];
  const layout = ov && ov.layout ? ov.layout : CATALOG.lays[rec[9]];
  const g = GEO.rects && GEO.rects[id];
  FILTERS.set(id, {
    id,
    title: rec[1] || id,
    colors: [rec[3] || '#FDE68A', rec[4] || '#FBCFE8', rec[5] || '#BFDBFE'],
    file: String(rec[6] || '').split('?')[0],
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

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) { reject(Object.assign(new Error('body too large'), { code: 'TOO_LARGE' })); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// ------------------------------------------------------- request extraction
// Mirrors the reference ExtractPhotoURLAndFilterID + ExtractUIDHint.
const PHOTO_KEYS = ['imageUrl', 'image_url', 'inputUrl', 'input_url', 'downloadUrl', 'download_url', 'photoUrl', 'photo_url', 'url'];
const FILTER_KEYS = ['filterId', 'filter_id', 'filterUid', 'filter_uid', 'filter', 'id'];
const UID_KEYS = ['original_app_user_id', 'userId', 'user_id', 'uid'];
const PHOTO_RE = /https?:\/\/[^\s"'<>\\)]+\.(?:jpg|jpeg|png|webp|heic)[^\s"'<>\\)]*/i;
const UID_RE = /"(?:original_app_user_id|user_id|userid|uid)"\s*:\s*"([^"]{4,64})"/i;

function pickString(scope, keys) {
  for (const k of keys) {
    const v = scope[k];
    if (typeof v === 'string' && v) return v;
  }
  return '';
}
function extractRequest(bodyStr) {
  let photoURL = '', filterID = '', uidHint = '';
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
        if (photoURL && filterID && uidHint) break;
      }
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
  return { photoURL: photoURL.trim(), filterID: filterID.trim(), uidHint: uidHint.trim() };
}

// ---------------------------------------------------------------- networking
async function fetchPhoto(url) {
  let lastErr = null;
  let backoff = 300;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, backoff));
    backoff *= 3;
    try {
      const resp = await fetch(url, {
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
      return buf;
    } catch (e) {
      lastErr = e;
      if (/too large/i.test(String(e && e.message))) break;
    }
  }
  throw lastErr || new Error('photo fetch failed');
}

// --------------------------------------------------------------- frame cache
const frameCache = new Map(); // `${id}` -> Buffer PNG resized to size
async function framePng(entry, size) {
  const key = entry.id + '@' + size;
  const hit = frameCache.get(key);
  if (hit) { frameCache.delete(key); frameCache.set(key, hit); return hit; }
  const file = path.join(FILTER_DIR, entry.file);
  if (!/^[A-Za-z0-9_.\-]+\.png$/i.test(entry.file)) throw new Error('bad frame file');
  const buf = await sharp(file).resize(size, size, { fit: 'fill' }).png().toBuffer();
  frameCache.set(key, buf);
  while (frameCache.size > 32) frameCache.delete(frameCache.keys().next().value);
  return buf;
}

// ------------------------------------------------------------- locket JSON
function locketJSON(dataURL, width, height, frame) {
  const inner = {
    outputUrl: dataURL, output_url: dataURL, url: dataURL,
    imageUrl: dataURL, image_url: dataURL, status: 200,
    data: {
      outputUrl: dataURL, output_url: dataURL, url: dataURL,
      imageUrl: dataURL, image_url: dataURL, status: 200,
    },
  };
  const result = {
    outputUrl: dataURL, output_url: dataURL, url: dataURL,
    imageUrl: dataURL, image_url: dataURL, status: 200,
    is_locked: false, is_gold: true, is_premium: true,
    requires_gold: false, requires_subscription: false,
    is_subscribed: true, unlocked: true,
    data: inner.data,
  };
  return {
    ok: true, frame: frame || 'burned', width, height,
    result, data: inner,
  };
}
function mockJSON(photoURL) {
  const obj = locketJSON(photoURL, 0, 0, 'mock');
  return obj;
}

// --------------------------------------------------------------- burn single
async function burnSingle(entry) {
  const size = BURN_SIZE;
  const photoBuf = await fetchPhoto(entry.photoURL);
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
  const complete = slots > 0 && snapshot.length >= slots;
  if (complete) stripSessions.delete(key);
  return { snapshot, complete };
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

async function handleFilter(photoURL, filterID, uidHint, auth) {
  const entry = FILTERS.get(filterID);
  if (!entry) return mockJSON(photoURL);
  const eff = Object.assign({}, entry, { photoURL });

  if (entry.slots <= 1) {
    return burnSingle(eff);
  }

  const rects = geo.sanitizeRects(entry.rects || geo.fallbackRects(entry.layout, entry.slots), entry.slots);
  const key = stripSessionKey(photoURL, auth, filterID, uidHint);
  if (!key) return burnSingle(eff);

  const photoBuf = await fetchPhoto(photoURL);
  const thumb = await stripThumb(photoBuf);
  const { snapshot, complete } = addToStripSession(key, photoURL, thumb, rects.length);
  const jpeg = await composeStrip(snapshot, eff, rects);
  const out = locketJSON('data:image/jpeg;base64,' + jpeg.toString('base64'), BURN_SIZE, BURN_SIZE, 'strip');
  out.photos = snapshot.length;
  out.slots = rects.length;
  out.complete = complete;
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
  const ts = req.headers['x-lalla-filter-ts'];
  const sig = req.headers['x-lalla-filter-sig'];
  if (!ts || !sig) return sendJson(res, 403, { ok: false, error: { message: 'missing signature headers', status: 'FORBIDDEN' } });
  const tsNum = Number(ts);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > (Number(CFG.maxSkewSec) || 300)) {
    return sendJson(res, 403, { ok: false, error: { message: 'stale timestamp', status: 'FORBIDDEN' } });
  }
  const bodyStr = body.toString('utf8');
  const len = Buffer.byteLength(bodyStr, 'utf8');
  if (!safeEqual(expectedSig(String(ts), String(len)), String(sig))) {
    console.warn('[bad sig]', req.socket.remoteAddress, 'ts=' + ts, 'len=' + len);
    return sendJson(res, 403, { ok: false, error: { message: 'bad signature', status: 'FORBIDDEN' } });
  }

  const t0 = Date.now();
  const ex = extractRequest(bodyStr);
  if (!/^https?:\/\//i.test(ex.photoURL)) {
    return sendJson(res, 400, { ok: false, error: { message: 'photoURL missing', status: 'BAD_REQUEST' } });
  }
  try {
    const out = await handleFilter(ex.photoURL, ex.filterID, ex.uidHint, req.headers['authorization'] || '');
    sendJson(res, 200, out);
    console.log('[' + new Date().toISOString() + '] filter id=' + ex.filterID + ' frame=' + out.frame +
      (out.slots ? ' photos=' + out.photos + '/' + out.slots + (out.complete ? ' complete' : '') : '') +
      ' ms=' + (Date.now() - t0));
  } catch (e) {
    console.error('[' + new Date().toISOString() + '] filter id=' + ex.filterID + ' ERROR ' + (e && e.message));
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

function lanAddresses() {
  const out = [];
  const nics = os.networkInterfaces();
  for (const name of Object.keys(nics)) {
    for (const ni of nics[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { return send(res, 400, 'text/plain', 'bad request'); }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch (e) { return send(res, 400, 'text/plain', 'bad request'); }

  if (req.method === 'GET' && pathname === '/health') return send(res, 200, 'text/plain', 'ok');
  if (req.method === 'GET' && pathname === '/') {
    return sendJson(res, 200, {
      ok: true, service: 'lalla-filter-server', version: '6.0.0',
      filters: FILTERS.size, multiSlot: FILTERS.size ? [...FILTERS.values()].filter(f => f.slots > 1).length : 0,
      burnSize: BURN_SIZE, routes: ['/health', '/assets/filters/<file>.png', 'POST /generateFilteredImage', 'POST /applyFilter'],
    });
  }
  if (req.method === 'GET' && pathname.startsWith('/assets/filters/')) return serveAsset(req, res, pathname);
  if (req.method === 'POST' && (pathname === '/generateFilteredImage' || pathname === '/applyFilter')) {
    return void handleFilterPost(req, res);
  }
  sendJson(res, 404, { ok: false, error: { message: 'not found', status: 'NOT_FOUND' } });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    const port = server.address().port;
    console.log('lalla-filter-server listening on ' + HOST + ':' + port + ' (' + FILTERS.size + ' filters)');
    const ips = lanAddresses();
    if (ips.length) {
      for (const ip of ips) console.log('  LAN: http://' + ip + ':' + port);
      console.log('  -> regenerate locket-filter.js with: node tools/gen-filter.js --base http://' + ips[0] + ':' + port);
    } else {
      console.log('  LAN: (no external IPv4 found; use http://<this-host-ip>:' + port + ')');
    }
    console.log('  POST /generateFilteredImage (signed) | GET /assets/filters/<file> | GET /health');
  });
}

module.exports = { server, FILTERS };
