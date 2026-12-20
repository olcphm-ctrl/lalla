// apply-hd.js â€” replaces 160x160 filter thumbnails with HD frames from tools/hd-map.json.
// Usage:
//   node tools/apply-hd.js                # verify + convert + update src/catalog.json
//   node tools/apply-hd.js --dry          # report only, touch nothing
//   node tools/apply-hd.js --force        # re-fetch and rewrite rows already on the HD token
//   node tools/apply-hd.js --cache <dir>  # download cache (default server/.hd-cache)
// Runtime: Node >= 18 + sharp (server/node_modules).
// Verify gate: candidate must be >= 600x600 RGBA and its visual distance to the
// current asset must be <= 12 (two-background 48px mean abs diff) unless --force.
// 600 floor: a handful of ImgBB frames only exist at 640-981px; still 16-38x the
// pixels of the 160px nightmarket thumbnail they replace.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const sharp = require(path.join(ROOT, 'server', 'node_modules', 'sharp'));
const CATALOG_PATH = path.join(ROOT, 'src', 'catalog.json');
const MAP_PATH = path.join(__dirname, 'hd-map.json');
const FILTER_DIR = path.join(ROOT, 'assets', 'filters');
const MANIFEST_PATH = path.join(ROOT, 'assets', 'hd-manifest.json');

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');
const FORCE = argv.includes('--force');
const cacheIdx = argv.indexOf('--cache');
const CACHE_DIR = cacheIdx !== -1 && argv[cacheIdx + 1] ? path.resolve(argv[cacheIdx + 1]) : path.join(ROOT, 'server', '.hd-cache');

const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
const map = JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'));
const TOKEN = map.token || 'hd-20261220-v1';
const ROWS = new Map(catalog.f.map(r => [r[0], r]));

function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

async function fetchCached(url, cacheName) {
  const p = path.join(CACHE_DIR, cacheName);
  if (fs.existsSync(p) && fs.statSync(p).size > 0) return fs.readFileSync(p);
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, 400 * Math.pow(3, attempt - 1)));
    try {
      const resp = await fetch(url, {
        redirect: 'follow',
        headers: { 'User-Agent': 'lalla-hd/1.0' },
        signal: AbortSignal.timeout(60000),
      });
      if (!resp.ok) { lastErr = new Error('HTTP ' + resp.status); continue; }
      const buf = Buffer.from(await resp.arrayBuffer());
      if (!buf.length) { lastErr = new Error('empty body'); continue; }
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(p, buf);
      return buf;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('fetch failed');
}

// Two-background perceptual signature: alpha shape + colour both count.
async function signature(buf) {
  const N = 48;
  const gray = await sharp(buf).resize(N, N, { fit: 'fill' }).flatten({ background: '#808080' }).raw().toBuffer();
  const white = await sharp(buf).resize(N, N, { fit: 'fill' }).flatten({ background: '#ffffff' }).raw().toBuffer();
  return [gray, white];
}
function distance(a, b) {
  let s = 0, n = 0;
  for (let k = 0; k < 2; k++) {
    const x = a[k], y = b[k];
    for (let i = 0; i < x.length; i++) { s += Math.abs(x[i] - y[i]); n++; }
  }
  return s / n;
}

async function main() {
  const stats = { total: Object.keys(map.frames).length, replaced: 0, skipped: 0, failed: 0, removedOld: 0, bytesBefore: 0, bytesAfter: 0 };
  const manifest = {};
  const errors = [];
  const oldFiles = new Set();

  for (const id of Object.keys(map.frames)) {
    const spec = map.frames[id];
    const row = ROWS.get(id);
    if (!row) { stats.failed++; errors.push(id + ': not in catalog'); continue; }
    const curFile = String(row[6] || '').split('?')[0];
    const already = curFile.toLowerCase().endsWith('.webp') && String(row[6]).indexOf('v=' + TOKEN) !== -1;
    if (already && !FORCE) { stats.skipped++; continue; }

    let buf;
    try {
      const cacheName = spec.src === 'locket-app' ? ('app_' + spec.ref + '.webp') : ('vip_' + spec.ref.replace(/[^A-Za-z0-9_.-]/g, '_') + '.png');
      buf = await fetchCached(spec.url, cacheName);
    } catch (e) { stats.failed++; errors.push(id + ': fetch ' + e.message); continue; }

    let meta;
    try { meta = await sharp(buf).metadata(); } catch (e) { stats.failed++; errors.push(id + ': decode ' + e.message); continue; }
    if (!meta.width || meta.width < 600 || meta.height < 600 || !meta.hasAlpha) {
      stats.failed++; errors.push(id + ': bad candidate ' + meta.width + 'x' + meta.height + ' alpha=' + meta.hasAlpha); continue;
    }

    const oldPath = path.join(FILTER_DIR, curFile);
    if (fs.existsSync(oldPath)) {
      try {
        const d = distance(await signature(fs.readFileSync(oldPath)), await signature(buf));
        if (d > 12 && !FORCE) {
          stats.failed++; errors.push(id + ': visual distance ' + d.toFixed(1) + ' > 12 (pass --force to override)'); continue;
        }
      } catch (e) { stats.failed++; errors.push(id + ': verify ' + e.message); continue; }
    } else if (!already) {
      stats.failed++; errors.push(id + ': current asset missing (' + curFile + ')'); continue;
    }

    let outBuf;
    if (spec.src === 'locket-app') {
      outBuf = buf; // 1920x1920 WebP RGBA kept byte-identical to ngocminhvn/locket-app
    } else {
      outBuf = await sharp(buf).webp({ quality: 95, alphaQuality: 100, effort: 6 }).toBuffer();
    }

    const outName = path.basename(curFile).replace(/\.png$/i, '') + '.webp';
    const outPath = path.join(FILTER_DIR, outName);
    const oldBytes = fs.existsSync(oldPath) ? fs.statSync(oldPath).size : 0;
    if (!DRY) {
      fs.writeFileSync(outPath, outBuf);
      if (oldPath !== outPath && fs.existsSync(oldPath)) oldFiles.add(curFile);
    }
    stats.replaced++;
    stats.bytesBefore += oldBytes;
    stats.bytesAfter += outBuf.length;
    manifest[id] = {
      src: spec.src, ref: spec.ref, file: outName,
      width: meta.width, height: meta.height, bytes: outBuf.length,
      sha256: sha256(outBuf), diff: spec.diff == null ? null : spec.diff,
    };
    row[6] = outName + '?v=' + TOKEN + '&s=' + sha256(outBuf).slice(0, 12);
  }

  if (!DRY && stats.replaced > 0) {
    // Remove old PNGs only when no catalog row still references them (base or overlay).
    const used = new Set();
    for (const r of catalog.f) {
      for (const s of [r[6], r[7]]) if (s) used.add(String(s).split('?')[0]);
    }
    for (const f of oldFiles) {
      if (used.has(f)) continue;
      const p = path.join(FILTER_DIR, f);
      if (fs.existsSync(p)) { fs.unlinkSync(p); stats.removedOld++; }
    }
    fs.writeFileSync(CATALOG_PATH, JSON.stringify(catalog), 'utf8');
    let prev = {};
    if (fs.existsSync(MANIFEST_PATH)) { try { prev = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')); } catch (e) { prev = {}; } }
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify({ token: TOKEN, updatedAt: new Date().toISOString(), frames: Object.assign(prev.frames || {}, manifest) }, null, 1), 'utf8');
  }

  console.log((DRY ? '[dry] ' : '') + 'hd apply: ' + stats.replaced + ' replaced, ' + stats.skipped + ' already-hd, ' + stats.failed + ' failed');
  console.log('  bytes: ' + stats.replaced + ' new frames = ' + (stats.bytesAfter / 1048576).toFixed(1) + ' MB, old removed = ' + stats.removedOld + ' files / ' + (stats.bytesBefore / 1048576).toFixed(2) + ' MB');
  if (errors.length) console.log('  errors:\n   ' + errors.join('\n   '));
  process.exit(stats.failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
