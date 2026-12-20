// gen-hd.js — builds assets/filters/hd/<file>.png (1024x1024 RGBA) for every kept filter.
// Usage:
//   node tools/gen-hd.js                     # build missing hd PNGs from tools/hd-map.json
//   node tools/gen-hd.js --force             # rebuild all
//   node tools/gen-hd.js --only <id>[,<id>…]  # one or more filter ids
//   node tools/gen-hd.js --check             # verify existing hd PNGs only, write nothing
//   node tools/gen-hd.js --cache <dir>       # source cache (default tools/.hd-cache)
//   node tools/gen-hd.js --esrgan <exe|dir>  # use Real-ESRGAN ncnn (Vulkan) for soft sources:
//                                            #   upscale entries  160px -> x4 realesrgan-x4plus-anime
//                                            #   native entries < 1024px -> x2 realesr-animevideov3
//                                            #   (models must sit next to the exe under models/)
// Runtime: Node >= 18 (global fetch, sharp under server/node_modules).
// Behind an HTTP proxy run with NODE_USE_ENV_PROXY=1 so fetch() honors HTTP_PROXY/HTTPS_PROXY.
//
// Sources, per tools/hd-map.json entry:
//   locket-app | imgbb : native frame (>= 640px) at entry.url -> resize fill 1024 lanczos3
//                        (or Real-ESRGAN x2 first when --esrgan is given and the source is < 1024px)
//   upscale            : 160px PNG in assets/filters -> Real-ESRGAN x4 anime -> resize 1024 lanczos3
//                        (falls back to resize 1024 lanczos3 + unsharp when --esrgan is not given)
// Real-ESRGAN is RGB-only, so the frame is split into premultiplied RGB + alpha, both upscaled,
// then recombined (un-premultiplied) before the final lanczos resize.
// Cache: tools/.hd-cache/<id>.webp|png (downloaded/seed bytes, never committed).
// Output bytes are committed so the phone only ever fetches flat PNG from raw GitHub.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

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
const ESRGAN_UPSCALE_CHAIN = [['realesrgan-x4plus-anime', 4]];
const ESRGAN_NATIVE_CHAIN = [['realesr-animevideov3-x2', 2]];

function resolveEsrgan(arg) {
  if (!arg) return null;
  const exe = /\.exe$/i.test(arg) ? path.resolve(arg) : path.join(path.resolve(arg), 'realesrgan-ncnn-vulkan.exe');
  const models = path.join(path.dirname(exe), 'models');
  if (!fs.existsSync(exe)) throw new Error('esrgan exe not found: ' + exe);
  if (!fs.existsSync(models)) throw new Error('esrgan models dir not found: ' + models);
  return { exe, models };
}
const ESRGAN = resolveEsrgan(opt('--esrgan'));
const ESRGAN_TMP = ESRGAN ? path.join(os.tmpdir(), 'gen-hd-esrgan-' + process.pid) : '';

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

// Real-ESRGAN ncnn takes 3-channel images only: split the frame into premultiplied RGB
// (no color fringe on transparent edges) and the alpha plane, run both through the same
// model chain, then recombine and resize to SIZE.
async function esrganUpscale(srcBuf, chain, tag) {
  fs.mkdirSync(ESRGAN_TMP, { recursive: true });
  const meta = await sharp(srcBuf).metadata();
  const w = meta.width, h = meta.height;
  const rgba = await sharp(srcBuf).ensureAlpha().raw().toBuffer();
  const n = w * h;
  const rgb = Buffer.alloc(n * 3), alpha = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3];
    alpha[i] = a;
    rgb[i * 3] = Math.round(rgba[i * 4] * a / 255);
    rgb[i * 3 + 1] = Math.round(rgba[i * 4 + 1] * a / 255);
    rgb[i * 3 + 2] = Math.round(rgba[i * 4 + 2] * a / 255);
  }
  let rgbPath = path.join(ESRGAN_TMP, tag + '_rgb.png');
  let alphaPath = path.join(ESRGAN_TMP, tag + '_a.png');
  await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).png().toFile(rgbPath);
  await sharp(alpha, { raw: { width: w, height: h, channels: 1 } }).png().toFile(alphaPath);
  for (let s = 0; s < chain.length; s++) {
    const [model, scale] = chain[s];
    const rgbOut = path.join(ESRGAN_TMP, tag + '_rgb_' + s + '.png');
    const alphaOut = path.join(ESRGAN_TMP, tag + '_a_' + s + '.png');
    for (const [inp, out] of [[rgbPath, rgbOut], [alphaPath, alphaOut]]) {
      execFileSync(ESRGAN.exe, ['-i', inp, '-o', out, '-m', ESRGAN.models, '-n', model, '-s', String(scale), '-f', 'png'],
        { timeout: 600000, stdio: 'ignore' });
    }
    rgbPath = rgbOut;
    alphaPath = alphaOut;
  }
  const rgbUp = await sharp(rgbPath).resize(SIZE, SIZE, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer({ resolveWithObject: true });
  const alphaUp = await sharp(alphaPath).resize(SIZE, SIZE, { fit: 'fill', kernel: 'lanczos3' }).greyscale().raw().toBuffer();
  const out = Buffer.alloc(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++) {
    const a = alphaUp[i];
    out[i * 4 + 3] = a;
    for (let c = 0; c < 3; c++) {
      const v = a > 0 ? rgbUp.data[i * 3 + c] * 255 / a : 0;
      out[i * 4 + c] = v > 255 ? 255 : Math.round(v);
    }
  }
  return sharp(out, { raw: { width: SIZE, height: SIZE, channels: 4 } }).png({ compressionLevel: 9, effort: 10 }).toBuffer();
}

async function render(id, entry, file) {
  if (entry.src === 'upscale') {
    const srcPath = path.join(SRC_DIR, file);
    if (!fs.existsSync(srcPath)) throw new Error(id + ': upscale source missing ' + srcPath);
    const srcBuf = fs.readFileSync(srcPath);
    if (ESRGAN) return esrganUpscale(srcBuf, ESRGAN_UPSCALE_CHAIN, 'u_' + id);
    return sharp(srcBuf).resize(SIZE, SIZE, { fit: 'fill', kernel: 'lanczos3' }).sharpen(UPSCALE_SHARPEN)
      .png({ compressionLevel: 9, effort: 10 }).toBuffer();
  }
  const buf = await sourceBytes(id, entry);
  if (ESRGAN) {
    const meta = await sharp(buf).metadata();
    if (Math.min(meta.width, meta.height) < SIZE) {
      return esrganUpscale(buf, ESRGAN_NATIVE_CHAIN, 'n_' + id);
    }
  }
  return sharp(buf).resize(SIZE, SIZE, { fit: 'fill', kernel: 'lanczos3' })
    .png({ compressionLevel: 9, effort: 10 }).toBuffer();
}

async function main() {
  fs.mkdirSync(HD_DIR, { recursive: true });
  const rows = P.keptFilters.map(r => ({ id: r[0], file: String(r[6]).split('?')[0] }));
  const onlyIds = ONLY ? ONLY.split(',').filter(Boolean) : null;
  if (onlyIds && !onlyIds.some(id => rows.some(r => r.id === id))) throw new Error('unknown kept id: ' + ONLY);
  const targets = onlyIds ? rows.filter(r => onlyIds.includes(r.id)) : rows;

  let built = 0, kept = 0, skipped = 0, totalBytes = 0, maxBytes = 0, maxFile = '', minBytes = 1e12, minFile = '';
  const bySrc = {};
  const problems = [];
  const t0 = Date.now();

  for (let ti = 0; ti < targets.length; ti++) {
    const { id, file } = targets[ti];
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
    if ((built % 20) === 0) {
      const elapsed = (Date.now() - t0) / 1000;
      console.log('  [' + (ti + 1) + '/' + targets.length + '] ' + id + ' ' + png.length + 'B  ' + elapsed.toFixed(0) + 's  (' + (elapsed / built).toFixed(1) + 's/frame)');
    }
  }

  if (ESRGAN_TMP) fs.rmSync(ESRGAN_TMP, { recursive: true, force: true });
  if (problems.length) {
    console.error('FAIL ' + problems.length + ' problem(s):');
    for (const p of problems.slice(0, 30)) console.error('  ' + p);
    process.exit(1);
  }
  const mode = CHECK ? 'checked' : 'written ' + built + ' / reused ' + kept;
  console.log('gen-hd ' + mode + '  size ' + SIZE + 'x' + SIZE + '  ' + (ESRGAN ? 'esrgan ' + ESRGAN.exe : 'lanczos') + '  ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
  if (built) console.log('built by src ' + JSON.stringify(bySrc));
  console.log('files ' + (CHECK ? skipped : targets.length) + '  total ' + (totalBytes / 1048576).toFixed(2) + ' MB' +
    '  min ' + minBytes + ' (' + minFile + ')  max ' + maxBytes + ' (' + maxFile + ')  cacheMax ' + FRAME_CACHE_MAX);
}

main().catch(e => { console.error('GEN-HD ERROR', e && e.message || e); process.exit(1); });
