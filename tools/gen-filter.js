// gen-filter.js — builds ../locket-filter.js v11.2 (offline on-device compositor, HD frames, lite path).
// Usage: node tools/gen-filter.js
//   Sources: tools/templates/locket-filter.js.tpl, tools/vendor/*, tools/policy.js,
//            src/catalog.json, src/geo.json, server/geo.js (pure rect math),
//            assets/filters/hd/ (1024x1024 PNG frames from tools/gen-hd.js, waifu2x cunet for soft sources)
//   Output : ../locket-filter.js — zero LAN/server dependency; frames fetched from
//            raw.githubusercontent.com and composited with bundled JS codecs.
//   v11.2: b1s-style response shape (20 URL copies: result/result.data/result.data.data leaf +
//        top-level data inner, status:200 in every object). v11.1: 10 URL copies (v11's 4-copy trim broke the app). v11: fewer CPU/RAM peaks (in-place EXIF
//        sampling, slot-cropped thumb 512 q70), JPEG q84 cap 320000B, frame retry, budget 45 / timeout 60.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const P = require('./policy.js');
const ROOT = P.ROOT;
const CATALOG = P.catalog;
const GEO = P.geo;
const geoMod = require(path.join(ROOT, 'server', 'geo.js'));

const HD_DIR = path.join(ROOT, 'assets', 'filters', 'hd');
const HD_SET = new Set(fs.existsSync(HD_DIR) ? fs.readdirSync(HD_DIR).filter(f => /\.png$/i.test(f)) : []);

const CFG = {
  version: 11,
  frameBase: P.policy.frameBase,
  size: 1024,
  quality: 84,
  minQuality: 70,
  maxJpegBytes: 320000,
  frameCacheMax: 700000,
  thumbSide: 512,
  thumbQuality: 70,
  sessionTtlMin: 60,
  photoTimeoutSec: 10,
  frameTimeoutSec: 12,
  scriptBudgetSec: 45,
  maxPhotoMP: 32,
};

function buildCatalog() {
  const cat = {};
  let singles = 0;
  let multis = 0;
  let hdUsed = 0;
  const slotsDist = {};
  const noRects = [];
  for (const rec of P.keptFilters) {
    const id = rec[0];
    const ov = (GEO.overrides && GEO.overrides[id]) || null;
    const declared = ov && ov.slots ? ov.slots : rec[8];
    const layout = ov && ov.layout ? ov.layout : CATALOG.lays[rec[9]];
    const grayRects = GEO.rects && GEO.rects[id];
    if (!grayRects && declared > 1) noRects.push(id);
    const rectsIn = grayRects
      ? grayRects.map(a => ({ x: a[0], y: a[1], w: a[2], h: a[3] }))
      : geoMod.fallbackRects(layout, declared);
    const rects = geoMod.sanitizeRects(rectsIn, declared);
    const slots = rects.length;
    const baseFile = String(rec[6] || '').split('?')[0];
    if (!baseFile) throw new Error('missing frame file for ' + id);
    const file = HD_SET.has(baseFile) ? 'hd/' + baseFile : baseFile;
    if (file !== baseFile) hdUsed++;
    const colorA = rec[4] || '#FBCFE8';
    const colorB = rec[5] || '#BFDBFE';
    if (slots <= 1) {
      cat[id] = [file, 1, colorA, colorB, null];
      singles++;
    } else {
      const flat = [];
      for (const r of rects) flat.push(r.x, r.y, r.w, r.h);
      cat[id] = [file, slots, colorA, colorB, flat];
      multis++;
      slotsDist[slots] = (slotsDist[slots] || 0) + 1;
    }
  }
  return { cat, singles, multis, hdUsed, slotsDist, noRects };
}

function buildDropped() {
  const out = {};
  for (const id of P.droppedIds) out[String(id).toLowerCase()] = 1;
  return out;
}

function wrapIife(exportName, src, prelude) {
  return 'var ' + exportName + ' = (function () {\n' +
    (prelude || '') +
    '  var module = { exports: {} };\n' +
    '  var exports = module.exports;\n' +
    src + '\n' +
    '  return module.exports;\n' +
    '})();';
}

function buildCodec() {
  const dir = path.join(ROOT, 'tools', 'vendor');
  const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
  const decoder = wrapIife('jpegDecode', read('jpeg-decoder.js'));
  const encoder = wrapIife('jpegEncode', read('jpeg-encoder.js'));
  const pako = wrapIife('pakoInflate', read('pako-inflate.min.js'));
  const upng = 'var UPNG = (function () {\n' +
    '  var window = { pako: pakoInflate };\n' +
    '  var module;\n' +
    '  var require;\n' +
    read('UPNG.js') + '\n' +
    '  return window.UPNG;\n' +
    '})();';
  return [decoder, encoder, pako, upng].join('\n\n');
}

function main() {
  const template = fs.readFileSync(path.join(ROOT, 'tools', 'templates', 'locket-filter.js.tpl'), 'utf8');
  const { cat, singles, multis, hdUsed, slotsDist, noRects } = buildCatalog();
  const dropped = buildDropped();
  const catalogJson = JSON.stringify(cat);
  const droppedJson = JSON.stringify(dropped);
  const cfgJson = JSON.stringify(CFG);
  const codec = buildCodec();

  let out = template;
  const subs = [
    ['__CFG__', cfgJson],
    ['__CATALOG__', catalogJson],
    ['__DROPPED__', droppedJson],
    ['__CODEC__', codec],
    ['__COUNT__', String(P.keptFilters.length)],
    ['__SIZE__', String(CFG.size)],
  ];
  for (const [token, value] of subs) {
    if (!out.includes(token)) throw new Error('template placeholder missing: ' + token);
    out = out.split(token).join(value);
  }
  for (const token of ['__CFG__', '__CATALOG__', '__DROPPED__', '__CODEC__', '__COUNT__', '__SIZE__']) {
    if (out.includes(token)) throw new Error('placeholder left in output: ' + token);
  }

  // Syntax check only — does not execute.
  new Function(out);

  const outPath = path.join(ROOT, 'locket-filter.js');
  fs.writeFileSync(outPath, out, 'utf8');

  const sha = crypto.createHash('sha256').update(fs.readFileSync(outPath)).digest('hex');
  console.log('locket-filter.js v' + CFG.version + '  ' + Buffer.byteLength(out, 'utf8') + ' bytes  sha256 ' + sha);
  console.log('filters ' + P.keptFilters.length + ' (single ' + singles + ', multi ' + multis + ')' +
    ' slots ' + JSON.stringify(slotsDist) + ' dropped ' + Object.keys(dropped).length + ' hd ' + hdUsed + '/' + P.keptFilters.length);
  console.log('catalog json ' + catalogJson.length + ' bytes, dropped json ' + droppedJson.length +
    ' bytes, codec ' + codec.length + ' bytes, frameBase ' + CFG.frameBase);
  if (noRects.length) console.log('multi without geo.rects (fallback used): ' + noRects.length + ' -> ' + noRects.slice(0, 10).join(', '));
}

main();
