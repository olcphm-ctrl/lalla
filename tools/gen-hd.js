// gen-hd.js — builds assets/filters/hd/<file>.png (1024x1024 RGBA) for every kept filter.
// Usage:
//   node tools/gen-hd.js                 # build missing hd PNGs from tools/hd-map.json
//   node tools/gen-hd.js --force         # rebuild all
//   node tools/gen-hd.js --only <id>     # one filter id
//   node tools/gen-hd.js --check         # verify existing hd PNGs only, write nothing
//   node tools/gen-hd.js --cache <dir>   # source cache (default tools/.hd-cache)
// Runtime: Node >= 18 (global fetch, sharp under server/node_modules).
// Behind an HTTP proxy run with NODE_USE_ENV_PROXY=1 so fetch() honors HTTP_PROXY/HTTPS_PROXY.
//
// Sources, per tools/hd-map.json entry:
//   locket-app | imgbb : native frame (>= 640px) at entry.url -> resize fill 1024 lanczos3
//   upscale            : 160px PNG in assets/filters -> resize fill 1024 lanczos3 + unsharp
// Cache: tools/.hd-cache/<id>.webp|png (downloaded/seed bytes, never committed).
// Output bytes are committed so the phone only ever fetches flat PNG from raw GitHub.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const sharp = require(path.join(ROOT, 'server', 'node_modules', 'sharp'));
const P = require('./policy.js');

const HD_DIR = path.join(ROOT, 'assets', 'filters', 'hd');
const SRC_DIR = path.join(ROOT, 'assets', 'filters');
const MAP_PATH = path.join(__dirname, 'hd-map.json');
const MAP = JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'));
const SIZE = MAP.size || 1024;
const FRAME_CACHE_MAX = 700000; // must stay >= largest hd PNG (client caches up to CFG.frameCacheMax)

const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
const opt = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };
const FORCE = flag('--force');
const CHECK = flag('--check');
const ONLY = opt('--only');
const CACHE_DIR = opt('--cache') ? path.resolve(opt('--cache')) : path.join(__dirname, '.hd-cache');

const UPSCALE_SHARPEN = { sigma: 2.0, m1: 0.6, m2: 1.2, x1: 2, y2: 8 };

function pngDims(buf) {
  if (!buf || buf.length < 24 || buf[0] !== 137 || buf[1] !== 80) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function cacheFile(id, url) {
  const ext = /\.png(\?|$)/i.test(url) ? '.png' : '.webp';
  return path.join(CACHE_DIR, id + ext);
}

async function sourceBytes(id, entry) {
  if (entry.src === 'upscale') return null;
  const hit = [path.join(CACHE_DIR, id + '.webp'), path.join(CACHE_DIR, id + '.png')].find(p => fs.existsSync(p));
  if (hit) return fs.readFileSync(hit);
  if (!entry.url) throw new Error(id + ': no url in hd-map');
  const resp = await fetch(entry.url, { redirect: 'follow' });
  if (!resp.ok) throw new Error(id + ': fetch ' + resp.status + ' ' + entry.url);
  const buf = Buffer.from(await resp.arrayBuffer());
  if (!(buf.length > 64)) throw new Error(id + ': empty body ' + entry.url);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(cacheFile(id, entry.url), buf);
  return buf;
}

async function render(id, entry, file) {
  let pipe;
  if (entry.src === 'upscale') {
    const srcPath = path.join(SRC_DIR, file);
    if (!fs.existsSync(srcPath)) throw new Error(id + ': upscale source missing ' + srcPath);
    pipe = sharp(fs.readFileSync(srcPath)).resize(SIZE, SIZE, { fit: 'fill', kernel: 'lanczos3' }).sharpen(UPSCALE_SHARPEN);
  } else {
    const buf = await sourceBytes(id, entry);
    pipe = sharp(buf).resize(SIZE, SIZE, { fit: 'fill', kernel: 'lanczos3' });
  }
  return pipe.png({ compressionLevel: 9, effort: 10 }).toBuffer();
}

async function main() {
  fs.mkdirSync(HD_DIR, { recursive: true });
  const rows = P.keptFilters.map(r => ({ id: r[0], file: String(r[6]).split('?')[0] }));
  const targets = ONLY ? rows.filter(r => r.id === ONLY) : rows;
  if (ONLY && !targets.length) throw new Error('unknown kept id: ' + ONLY);

  let built = 0, kept = 0, skipped = 0, totalBytes = 0, maxBytes = 0, maxFile = '', minBytes = 1e12, minFile = '';
  const bySrc = {};
  const problems = [];
  const t0 = Date.now();

  for (const { id, file } of targets) {
    const entry = MAP.frames[id];
    const outPath = path.join(HD_DIR, file);
    if (!entry) { problems.push(id + ': not in hd-map'); continue; }
    if (CHECK) {
      if (!fs.existsSync(outPath)) { problems.push(id + ': missing ' + file); continue; }
      const buf = fs.readFileSync(outPath);
      const d = pngDims(buf);
      if (!d || d.width !== SIZE || d.height !== SIZE) problems.push(id + ': dims ' + (d ? d.width + 'x' + d.height : 'bad-png'));
      else if (buf.length > FRAME_CACHE_MAX) problems.push(id + ': ' + buf.length + 'B > frameCacheMax ' + FRAME_CACHE_MAX);
      totalBytes += buf.length;
      if (buf.length > maxBytes) { maxBytes = buf.length; maxFile = file; }
      if (buf.length < minBytes) { minBytes = buf.length; minFile = file; }
      skipped++;
      continue;
    }
    if (!FORCE && fs.existsSync(outPath)) {
      const buf = fs.readFileSync(outPath);
      const d = pngDims(buf);
      if (d && d.width === SIZE && d.height === SIZE) {
        kept++; totalBytes += buf.length;
        if (buf.length > maxBytes) { maxBytes = buf.length; maxFile = file; }
        if (buf.length < minBytes) { minBytes = buf.length; minFile = file; }
        continue;
      }
    }
    const png = await render(id, entry, file);
    const d = pngDims(png);
    if (!d || d.width !== SIZE || d.height !== SIZE) throw new Error(id + ': render bad png');
    if (png.length > FRAME_CACHE_MAX) throw new Error(id + ': render ' + png.length + 'B > frameCacheMax ' + FRAME_CACHE_MAX);
    fs.writeFileSync(outPath, png);
    built++;
    bySrc[entry.src] = (bySrc[entry.src] || 0) + 1;
    totalBytes += png.length;
    if (png.length > maxBytes) { maxBytes = png.length; maxFile = file; }
    if (png.length < minBytes) { minBytes = png.length; minFile = file; }
  }

  if (problems.length) {
    console.error('FAIL ' + problems.length + ' problem(s):');
    for (const p of problems.slice(0, 30)) console.error('  ' + p);
    process.exit(1);
  }
  const mode = CHECK ? 'checked' : 'written ' + built + ' / reused ' + kept;
  console.log('gen-hd ' + mode + '  size ' + SIZE + 'x' + SIZE + '  ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
  if (built) console.log('built by src ' + JSON.stringify(bySrc));
  console.log('files ' + (CHECK ? skipped : targets.length) + '  total ' + (totalBytes / 1048576).toFixed(2) + ' MB' +
    '  min ' + minBytes + ' (' + minFile + ')  max ' + maxBytes + ' (' + maxFile + ')  cacheMax ' + FRAME_CACHE_MAX);
}

main().catch(e => { console.error('GEN-HD ERROR', e && e.message || e); process.exit(1); });
