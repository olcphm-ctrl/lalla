// gen-web.js — writes ../docs/catalog.js for the browser photobooth.
// Usage: node tools/gen-web.js  (run after gen-filter.js; reads the built locket-filter.js)
// Source of truth: the same CAT (frame file, slot count, slot rects) and CFG.frameBase
// that the on-device Stash compositor uses, plus titles/categories from src/catalog.json.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const built = fs.readFileSync(path.join(ROOT, 'locket-filter.js'), 'utf8');

function extract(name) {
  const key = 'var ' + name + ' = ';
  const i = built.indexOf(key);
  if (i < 0) throw new Error('missing var ' + name + ' in locket-filter.js');
  const end = built.indexOf('\n', i);
  let raw = built.slice(i + key.length, end).trim();
  const semi = raw.lastIndexOf(';');
  if (semi >= 0) raw = raw.slice(0, semi);
  return JSON.parse(raw);
}

const CAT = extract('CAT');
const CFG = extract('CFG');
const catalog = require(path.join(ROOT, 'src', 'catalog.json'));
const metaById = new Map(catalog.f.map(rec => [rec[0], rec]));

const cats = [];
const items = [];
let noMeta = 0;
for (const id of Object.keys(CAT)) {
  const c = CAT[id];
  const rec = metaById.get(id);
  if (!rec) noMeta++;
  const title = (rec && rec[1]) || id;
  const cat = catalog.cats[rec && typeof rec[2] === 'number' ? rec[2] : 0] || 'Khác';
  if (!cats.includes(cat)) cats.push(cat);
  items.push({ id, t: title, c: cat, f: c[0], n: c[1], r: c[4] });
}

const base = CFG.frameBase;
const out = {
  v: CFG.version,
  size: CFG.size,
  base: {
    jsd: 'https://cdn.jsdelivr.net/gh/olcphm-ctrl/lalla@main/assets/filters/',
    raw: base,
  },
  cats,
  items,
};
const js = 'window.LALLA = ' + JSON.stringify(out) + ';\n';
fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'docs', 'catalog.js'), js, 'utf8');
console.log('docs/catalog.js  ' + Buffer.byteLength(js) + ' bytes  items ' + items.length + '  cats ' + cats.length + '  noMeta ' + noMeta);
console.log('slots 1:' + items.filter(i => i.n === 1).length + ' >1:' + items.filter(i => i.n > 1).length);
