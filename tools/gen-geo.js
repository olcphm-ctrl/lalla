// gen-geo.js — builds ../src/geo.json from catalog.json + assets/filters/*.png
// Usage: node tools/gen-geo.js
//   For every multi-slot filter (slots > 1): detect transparent windows from
//   the PNG alpha channel (server/geo.js). Strict count match wins; a loose
//   detection with a different count becomes a slot/layout override; frames
//   with no usable alpha geometry get no entry (server falls back to a grid).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const sharp = require(path.join(ROOT, 'server', 'node_modules', 'sharp'));
const geo = require(path.join(ROOT, 'server', 'geo.js'));

const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'catalog.json'), 'utf8'));
const lays = catalog.lays;
const filtDir = path.join(ROOT, 'assets', 'filters');

// Manual overrides for frames whose PNG has no usable photo windows
// (verified by looking at the image). slots=1 => single burn (frame over photo).
const MANUAL = {
  pb_khung1_han_toan: { slots: 1, layout: 'single_1' },
  // 4-window cutout frames: alpha detector misses them (pb_instant_4cut / pb_thanh_hoa)
  // or splits one window wrong (pb_nghe_an). Rects verified by eye, 1200-space.
  pb_instant_4cut: {
    slots: 4, layout: 'grid_2x2',
    rects: [[353, 368, 218, 218], [675, 345, 225, 218], [375, 690, 218, 225], [698, 668, 225, 225]],
  },
  pb_thanh_hoa: {
    slots: 4, layout: 'grid_2x2',
    rects: [[150, 233, 443, 368], [608, 233, 450, 368], [143, 615, 450, 398], [608, 615, 450, 398]],
  },
  pb_nghe_an: {
    slots: 4, layout: 'grid_2x2',
    rects: [[150, 233, 443, 360], [608, 233, 443, 360], [150, 608, 443, 390], [608, 608, 443, 390]],
  },
};

const LAYOUT_FOR_SLOTS = { 1: 'single_1', 2: 'multi_2', 3: 'multi_3' };

function layoutForDetected(rects) {
  const n = rects.length;
  if (LAYOUT_FOR_SLOTS[n]) return LAYOUT_FOR_SLOTS[n];
  if (n === 4) {
    const s = rects.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
    // 2x2: the second box shares the top band but sits in another column.
    if (s[1].x > s[0].x + 50) return 'grid_2x2';
    return 'multi_4';
  }
  return null;
}

async function main() {
  const rects = {};
  const overrides = {};
  let strict = 0, loose = 0, manual = 0, missed = [];
  const multi = catalog.f.filter(r => r[8] > 1);
  for (const r of multi) {
    const id = r[0], slots = r[8], layout = lays[r[9]];
    const file = r[6].split('?')[0];
    if (MANUAL[id]) {
      const m = MANUAL[id];
      overrides[id] = { slots: m.slots, layout: m.layout };
      if (m.rects) rects[id] = m.rects;
      manual++;
      continue;
    }
    const buf = fs.readFileSync(path.join(filtDir, file));
    let res = null;
    try { res = await geo.detectSlots(sharp, buf, slots); } catch (e) { res = null; }
    if (res) {
      rects[id] = res.map(q => [q.x, q.y, q.w, q.h]);
      strict++;
      continue;
    }
    let lres = null;
    try { lres = await geo.detectSlots(sharp, buf, slots, { loose: true }); } catch (e) { lres = null; }
    if (lres && lres.length >= 2) {
      const lay = layoutForDetected(lres);
      if (lay) {
        rects[id] = lres.map(q => [q.x, q.y, q.w, q.h]);
        overrides[id] = { slots: lres.length, layout: lay };
        loose++;
        continue;
      }
    }
    missed.push(id + ' [' + layout + '/' + slots + ']');
  }

  const out = {
    version: 1,
    source: 'tools/gen-geo.js',
    catalogSha: crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'src', 'catalog.json'))).digest('hex').slice(0, 16),
    multi: multi.length,
    strict, loose, manual,
    fallback: missed.length,
    overrides,
    rects,
  };
  const outPath = path.join(ROOT, 'src', 'geo.json');
  fs.writeFileSync(outPath, JSON.stringify(out), 'utf8');
  console.log('geo.json written:', outPath, fs.statSync(outPath).size, 'bytes');
  console.log('multi:', multi.length, '| strict:', strict, '| loose:', loose, '| manual:', manual, '| fallback:', missed.length);
  console.log('overrides:', JSON.stringify(overrides));
  if (missed.length) console.log('fallback ids:', missed.join(', '));
}

main().catch(e => { console.error(e); process.exit(1); });
