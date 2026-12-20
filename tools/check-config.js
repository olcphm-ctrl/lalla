// check-config.js — kiem tra tinh nhat quan cua stash-config.yaml, khong can dependency
// Usage: node tools/check-config.js [--net]
//   --net  : fetch tung script-provider URL de xac nhan 200 + basename khop
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const CONFIG = path.join(ROOT, 'stash-config.yaml');
const NET = process.argv.includes('--net');

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log('PASS  ' + name + (detail ? '  — ' + detail : '')); }
  else { fail++; failures.push(name); console.log('FAIL  ' + name + (detail ? '  — ' + detail : '')); }
}

const src = fs.readFileSync(CONFIG, 'utf8');
const lines = src.split(/\r?\n/);
const indentOf = l => l.length - l.trimStart().length;

// ---------------------------------------------------------------- YAML slice
// Tra ve cac dong thuoc block `key:` dat tai cot `indent`, dung o dong co indent <= indent.
function blockAfter(key, indent) {
  const needle = ' '.repeat(indent) + key + ':';
  const i = lines.findIndex(l => l.trimEnd() === needle);
  if (i < 0) return null;
  const out = [];
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j];
    if (!l.trim()) { out.push(l); continue; }
    if (l.trimStart().startsWith('#')) { out.push(l); continue; }
    if (indentOf(l) <= indent) break;
    out.push(l);
  }
  return out;
}

const topKeys = lines.filter(l => l && indentOf(l) === 0 && /^[A-Za-z][\w-]*:/.test(l))
  .map(l => l.split(':')[0]);

// ------------------------------------------------------------------ YAML lint
check('yaml: no tab characters', src.indexOf('\t') === -1);
check('yaml: no CRLF', src.indexOf('\r') === -1, src.indexOf('\r') === -1 ? 'LF only' : 'CRLF found');
const KNOWN = new Set(['mode', 'log-level', 'find-process-mode', 'allow-lan', 'ipv6', 'profile',
  'proxy-groups', 'http', 'script-providers', 'rules', 'dns']);
const unknown = topKeys.filter(k => !KNOWN.has(k));
check('yaml: top-level keys known', unknown.length === 0, unknown.join(', ') || topKeys.length + ' keys');

// ------------------------------------------------------------------- http
const mitmBlock = blockAfter('mitm', 2);
const mitmHosts = (mitmBlock || [])
  .map(l => l.trim())
  .filter(l => l.startsWith('- '))
  .map(l => l.slice(2).trim().replace(/^["']|["']$/g, ''))
  .filter(Boolean);
check('http.mitm present', mitmHosts.length > 0, mitmHosts.length + ' hosts');

function hostMatchesMitm(frag) {
  return mitmHosts.some(h => {
    const bare = h.replace(/^-/, '').replace(/^\*?\.?/, '');
    return h === frag || bare === frag || bare.endsWith('.' + frag) || frag.endsWith('.' + bare);
  });
}

// --------------------------------------------------------------- http.script
const scriptBlock = blockAfter('script', 2) || [];
const scripts = [];
for (let i = 0; i < scriptBlock.length; i++) {
  const l = scriptBlock[i];
  const m = l.match(/^\s*- match:\s*'(.*)'\s*$/);
  if (!m) continue;
  const item = { match: m[1], name: null, type: null, requireBody: null };
  for (let j = i + 1; j < scriptBlock.length; j++) {
    const n = scriptBlock[j];
    if (/^\s*- match:/.test(n)) break;
    const kv = n.match(/^\s*(name|type|require-body):\s*(\S+)\s*$/);
    if (kv) {
      if (kv[1] === 'name') item.name = kv[2];
      if (kv[1] === 'type') item.type = kv[2];
      if (kv[1] === 'require-body') item.requireBody = kv[2] === 'true';
    }
  }
  scripts.push(item);
}
check('http.script: entries found', scripts.length > 0, scripts.length + ' scripts');
check('http.script: every entry has name + type',
  scripts.every(s => s.name && s.type), scripts.filter(s => !s.name || !s.type).map(s => s.match).join(' | ') || 'ok');
check('http.script: type in {request,response}',
  scripts.every(s => s.type === 'request' || s.type === 'response'),
  [...new Set(scripts.map(s => s.type))].join(','));
check('http.script: no duplicate names',
  new Set(scripts.map(s => s.name)).size === scripts.length);

// Response scripts must be able to read the body: require-body true, else body empty.
const badBody = scripts.filter(s => s.type === 'response' && !s.requireBody);
check('http.script: response scripts set require-body', badBody.length === 0,
  badBody.map(s => s.name).join(', ') || 'ok');

// ----------------------------------------------------------------- providers
const providerBlock = blockAfter('script-providers', 0) || [];
const providers = {};
let cur = null;
for (const l of providerBlock) {
  if (!l.trim() || l.trimStart().startsWith('#')) continue;
  const k = l.match(/^\s{2}([A-Za-z0-9_.-]+):\s*$/);
  if (k) { cur = k[1]; providers[cur] = {}; continue; }
  const kv = l.match(/^\s{4}(url|interval|force-update):\s*(\S+)\s*$/);
  if (kv && cur) providers[cur][kv[1]] = kv[2].replace(/^["']|["']$/g, '');
}
const providerNames = Object.keys(providers);
check('script-providers: entries found', providerNames.length > 0, providerNames.length + ' providers');

const referenced = new Set(scripts.map(s => s.name));
const missingProvider = [...referenced].filter(n => !providerNames.includes(n));
const orphanProvider = providerNames.filter(n => !referenced.has(n));
check('script -> provider: every script has a provider', missingProvider.length === 0,
  missingProvider.join(', ') || 'ok');
check('provider -> script: no orphan provider', orphanProvider.length === 0,
  orphanProvider.join(', ') || 'ok');
check('script-providers: every entry has https url',
  providerNames.every(n => /^https:\/\/\S+$/.test(providers[n].url || '')),
  providerNames.filter(n => !/^https:\/\//.test(providers[n].url || '')).join(', ') || 'ok');

// Local file ownership: the scripts we build here must exist next to the config.
const OURS = ['locket-header.js', 'locket-sub.js', 'locket-rc.js', 'locket-api.js', 'locket-region.js', 'locket-filter.js'];
for (const f of OURS) {
  const p = path.join(ROOT, f);
  check('local: ' + f + ' exists', fs.existsSync(p),
    fs.existsSync(p) ? fs.statSync(p).size + ' bytes' : 'MISSING');
}
// Provider basename must equal the local filename for the scripts we own.
for (const n of providerNames) {
  const base = (providers[n].url || '').split('/').pop();
  if (OURS.includes(base)) {
    check('provider: ' + n + ' -> ' + base, fs.existsSync(path.join(ROOT, base)));
  }
}

// --------------------------------------------------------------- mitm coverage
// Moi script phai co it nhat mot fragment domain trung voi mot host trong mitm,
// neu khong script se khong bao gio chay (mitm la dieu kien bat buoc).
function domainsIn(pat) {
  const out = [];
  const re = /([A-Za-z0-9-]+(?:\\\.[A-Za-z0-9-]+)+)/g;
  let m;
  while ((m = re.exec(pat))) out.push(m[1].replace(/\\\./g, '.'));
  return out;
}
const uncovered = [];
for (const s of scripts) {
  const frags = domainsIn(s.match);
  const hit = frags.some(hostMatchesMitm);
  if (!hit) uncovered.push(s.name + ' [' + frags.join(',') + ']');
}
check('mitm: every script matches a mitm host', uncovered.length === 0, uncovered.join(' | ') || 'ok');

// ------------------------------------------------------------- header-rewrite
const hrBlock = blockAfter('header-rewrite', 2) || [];
const hrHeaders = [];
for (const l of hrBlock) {
  const m = l.match(/^\s*-\s*'.*\brequest-del\s+(\S+?)\s*'\s*$/);
  if (m) hrHeaders.push(m[1].toLowerCase());
}
check('header-rewrite: request-del rules present', hrHeaders.length > 0, hrHeaders.join(', '));

// request-del names must be a subset of the STRIP list in locket-header.js,
// otherwise the two layers disagree and one of them is dead code.
const headerSrc = fs.existsSync(path.join(ROOT, 'locket-header.js'))
  ? fs.readFileSync(path.join(ROOT, 'locket-header.js'), 'utf8') : '';
const stripBlock = (headerSrc.match(/STRIP\s*=\s*\[([\s\S]*?)\]/) || [, ''])[1];
const stripNames = [...stripBlock.matchAll(/"([^"]+)"/g)].map(m => m[1].toLowerCase());
const notInScript = hrHeaders.filter(h => !stripNames.includes(h));
check('header-rewrite ⊆ locket-header STRIP', notInScript.length === 0,
  notInScript.join(', ') || hrHeaders.length + '/' + stripNames.length);

// ---------------------------------------------------------- assets / catalog
const catalogPath = path.join(ROOT, 'src', 'catalog.json');
const geoPath = path.join(ROOT, 'src', 'geo.json');
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const geo = JSON.parse(fs.readFileSync(geoPath, 'utf8'));
const filterDir = path.join(ROOT, 'assets', 'filters');
const assetFiles = fs.existsSync(filterDir) ? fs.readdirSync(filterDir).filter(f => /\.(png|webp)$/i.test(f)) : [];
const pngFiles = assetFiles.filter(f => /\.png$/i.test(f));
const webpFiles = assetFiles.filter(f => /\.webp$/i.test(f));
check('assets: filters dir has PNG/WebP frames', assetFiles.length >= catalog.f.length,
  pngFiles.length + ' png + ' + webpFiles.length + ' webp = ' + assetFiles.length + ' / ' + catalog.f.length + ' filters');

const missingFiles = [];
for (const r of catalog.f) {
  const files = [r[6], r[7]].filter(Boolean).map(s => String(s).split('?')[0]);
  for (const f of files) if (!fs.existsSync(path.join(filterDir, f))) missingFiles.push(f);
}
check('assets: every catalog file exists', missingFiles.length === 0, missingFiles.slice(0, 8).join(', ') || 'ok');

const hdRows = catalog.f.filter(r => /\.webp(\?|$)/i.test(String(r[6] || '')));
const hdManifestPath = path.join(ROOT, 'assets', 'hd-manifest.json');
let hdManifest = null;
try { hdManifest = JSON.parse(fs.readFileSync(hdManifestPath, 'utf8')); } catch (e) { hdManifest = null; }
const hdManifestN = hdManifest && hdManifest.frames ? Object.keys(hdManifest.frames).length : -1;
check('assets: HD webp rows + manifest match', hdRows.length > 0 && hdRows.length === hdManifestN && hdRows.length === webpFiles.length,
  hdRows.length + ' webp rows | manifest ' + hdManifestN + ' | files ' + webpFiles.length);
const hdRowsMissingToken = hdRows.filter(r => String(r[6]).indexOf('?v=hd-') === -1);
check('assets: HD rows carry hd token', hdRowsMissingToken.length === 0, hdRowsMissingToken.slice(0, 5).map(r => r[0]).join(', ') || 'ok');

const catSha = crypto.createHash('sha256').update(fs.readFileSync(catalogPath)).digest('hex').slice(0, 16);
check('geo: catalogSha matches catalog.json', geo.catalogSha === catSha, geo.catalogSha + ' vs ' + catSha);
const multiIds = catalog.f.filter(r => r[8] > 1).map(r => r[0]);
const uncoveredGeo = multiIds.filter(id => !(geo.rects && geo.rects[id]) && !(geo.overrides && geo.overrides[id]));
check('geo: every multi-slot filter has rects or override', uncoveredGeo.length === 0,
  multiIds.length + ' multi | ' + Object.keys(geo.rects || {}).length + ' rects | ' + Object.keys(geo.overrides || {}).length + ' overrides');
const badOverride = Object.keys(geo.overrides || {}).filter(id => !catalog.f.some(r => r[0] === id));
check('geo: overrides reference catalog ids', badOverride.length === 0, badOverride.join(', ') || 'ok');
const lays = catalog.lays || [];
const badOverrideShape = Object.entries(geo.overrides || {}).filter(([id, ov]) =>
  !ov || !(Number.isInteger(ov.slots) && ov.slots >= 1 && ov.slots <= 5) || !lays.includes(ov.layout));
check('geo: overrides have valid slots/layout', badOverrideShape.length === 0,
  badOverrideShape.map(([id]) => id).join(', ') || Object.keys(geo.overrides || {}).length + ' overrides');
check('geo: no fallback multi frames', (geo.fallback || 0) === 0, 'fallback=' + geo.fallback);

// Effective multi slots must equal the rect count; single-slot frames carry no rects.
const slotMismatch = [];
let effectiveMulti = 0;
for (const r of catalog.f) {
  const id = r[0];
  const ov = (geo.overrides || {})[id];
  const eff = ov && ov.slots ? ov.slots : r[8];
  const rr = (geo.rects || {})[id];
  if (eff > 1) {
    effectiveMulti++;
    if (!rr || rr.length !== eff) slotMismatch.push(id + ':' + (rr ? rr.length : 0) + '!=' + eff);
  } else if (rr && rr.length) {
    slotMismatch.push(id + ':single-with-rects');
  }
}
check('geo: effective multi rects length === slots', slotMismatch.length === 0,
  slotMismatch.slice(0, 6).join(', ') || effectiveMulti + ' multi, ' + Object.keys(geo.rects || {}).length + ' rects');

function readingOrder(rects) {
  if (!Array.isArray(rects) || rects.length < 2) return rects;
  const hs = rects.map(r => r[3]).sort((a, b) => a - b);
  const med = hs[Math.floor(hs.length / 2)];
  const tol = Math.max(20, Math.round(med * 0.35));
  const items = rects.map(r => ({ r }));
  items.sort((a, b) => (a.r[1] - b.r[1]) || (a.r[0] - b.r[0]));
  const rows = [];
  for (const it of items) {
    let row = null;
    for (const rw of rows) if (Math.abs(rw.y - it.r[1]) <= tol) { row = rw; break; }
    if (!row) { row = { y: it.r[1], items: [] }; rows.push(row); }
    row.items.push(it);
  }
  rows.sort((a, b) => a.y - b.y);
  const out = [];
  for (const rw of rows) {
    rw.items.sort((a, b) => a.r[0] - b.r[0]);
    for (const it of rw.items) out.push(it.r);
  }
  return out;
}
const orderExempt = geo.orderExempt || [];
const badOrder = [];
for (const [id, rr] of Object.entries(geo.rects || {})) {
  if (orderExempt.includes(id)) continue;
  const sorted = readingOrder(rr.map(q => q.slice()));
  const same = rr.every((q, i) => q[0] === sorted[i][0] && q[1] === sorted[i][1] && q[2] === sorted[i][2] && q[3] === sorted[i][3]);
  if (!same) badOrder.push(id);
}
check('geo: rects in reading order (manual-order exempt)', badOrder.length === 0,
  badOrder.slice(0, 6).join(', ') || ((Object.keys(geo.rects || {}).length - orderExempt.length) + ' checked, ' + orderExempt.length + ' exempt'));

// ------------------------------------------------------------- built scripts
const rcSrc = fs.existsSync(path.join(ROOT, 'locket-rc.js')) ? fs.readFileSync(path.join(ROOT, 'locket-rc.js'), 'utf8') : '';
check('locket-rc.js: camera_filter_config embedded', rcSrc.indexOf('camera_filter_config') !== -1 && rcSrc.indexOf('remoteFilters') !== -1);
check('locket-rc.js: celebrity_filter_config embedded', rcSrc.indexOf('celebrity_filter_config') !== -1 && rcSrc.indexOf('locket_admin_custom') !== -1);
check('locket-rc.js: 520 filters baked', rcSrc.indexOf('pb_cosmic_besties') !== -1 && rcSrc.indexOf('pb_khung1_han_toan') !== -1);
const hdRcMissing = hdRows.filter(r => rcSrc.indexOf(String(r[6])) === -1);
check('locket-rc.js: HD webp URLs + hd token baked', hdRows.length > 0 && hdRcMissing.length === 0,
  hdRows.length + ' HD rows' + (hdRcMissing.length ? ', missing ' + hdRcMissing.slice(0, 3).map(r => r[0]).join(',') : ''));
const filterSrc = fs.existsSync(path.join(ROOT, 'locket-filter.js')) ? fs.readFileSync(path.join(ROOT, 'locket-filter.js'), 'utf8') : '';
check('locket-filter.js: signed POST + mock fallback', filterSrc.indexOf('X-Lalla-Filter-Sig') !== -1 && filterSrc.indexOf("frame: 'mock'") !== -1);
check('locket-filter.js: stateless strip session baked', filterSrc.indexOf('lalla_photos') !== -1 && filterSrc.indexOf('$persistentStore') !== -1 && filterSrc.indexOf('lalla_strip_v2') !== -1 && /var MULTI = \{/.test(filterSrc));
const needNames = ['locket_region', 'locket_filter_req', 'locket_filter_resp', 'locket_api'];
const scriptNames = new Set(scripts.map(s => s.name));
const missingScripts = needNames.filter(n => !scriptNames.has(n));
check('http.script: v6 Locket scripts present', missingScripts.length === 0, missingScripts.join(', ') || needNames.join(', '));
const filterReq = scripts.find(s => s.name === 'locket_filter_req');
check('http.script: locket_filter_req require-body true', !!(filterReq && filterReq.requireBody), filterReq ? String(filterReq.requireBody) : 'missing');

// --------------------------------------------------------------------- rules
const ruleBlock = blockAfter('rules', 0) || [];
const rules = ruleBlock
  .filter(l => l.trim().startsWith('- '))
  .map(l => l.trim().slice(2).trim());
check('rules: present', rules.length > 0, rules.length + ' rules');

function policyOf(rule) {
  let depth = 0, last = -1;
  for (let i = 0; i < rule.length; i++) {
    const c = rule[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) last = i;
  }
  return last < 0 ? '' : rule.slice(last + 1).trim();
}

const groupsBlock = blockAfter('proxy-groups', 0) || [];
const groups = groupsBlock
  .filter(l => /^\s*- name:/.test(l))
  .map(l => l.replace(/^\s*- name:\s*/, '').replace(/^["']|["']$/g, '').trim());
check('proxy-groups: present', groups.length > 0, groups.join(', '));

const BUILTIN = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS']);
const badTargets = rules
  .map(r => ({ r, p: policyOf(r) }))
  .filter(({ p }) => !p || (!BUILTIN.has(p) && !groups.includes(p)));
check('rules: every target resolves to a group or builtin', badTargets.length === 0,
  badTargets.map(x => x.p + ' <- ' + x.r.slice(0, 50)).join(' | ') || 'ok');
check('rules: final MATCH rule present', rules.some(r => /^MATCH,/.test(r)));
check('rules: no duplicate rule strings', new Set(rules).size === rules.length,
  (rules.length - new Set(rules).size) + ' dup');

// ------------------------------------------------------------------ dns/fakeip
const fakeIpBlock = blockAfter('fake-ip-filter', 2) || [];
check('dns: fake-ip-filter present', fakeIpBlock.filter(l => l.trim().startsWith('- ')).length > 0,
  fakeIpBlock.filter(l => l.trim().startsWith('- ')).length + ' filters');

// ------------------------------------------------------------- --net (optional)
async function netChecks() {
  for (const n of providerNames) {
    const url = providers[n].url;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'check-config/1.0' } });
      const body = await r.text();
      check('net: ' + n, r.status === 200 && body.length > 0,
        r.status + ' ' + body.length + ' bytes');
    } catch (e) {
      check('net: ' + n, false, 'fetch error: ' + e.message);
    }
  }
}

(async () => {
  if (NET) await netChecks();
  console.log('\n' + (fail === 0 ? 'ALL PASSED' : fail + ' FAILED') + ' (' + pass + ' checks)');
  if (fail) console.log('failed: ' + failures.join(', '));
  process.exit(fail === 0 ? 0 : 1);
})();
